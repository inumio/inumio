import fs from 'node:fs';
import path from 'node:path';
import type { AiConfig } from '../server/config.js';
import type { DB } from '../server/db.js';
import type { Message } from '../shared/types.js';
import { aiBotId } from '../server/bot-identity.js';
import { findShortcodeMatches } from '../shared/emoji.js';
import { findRichLinks } from '../shared/richtext.js';
import { getCustomEmojiFile, listCustomEmoji } from '../server/custom-emoji.js';
import { SettingsReader } from './settings.js';
import { forwardableVisionImage } from './image-format.js';
import {
  fetchGuardedImage,
  ImageFetchError,
  type ImageTransport,
} from './image-fetch.js';

export interface VisionSettings {
  enabled: boolean;
  maxBytes: number;
  maxImages: number;
}

/** One image forwarded to vision, with the source label the model is shown. */
export interface VisionImage {
  source: string;
  dataUrl: string;
}

export interface VisionResolveOptions {
  /** Test-only transport for URL images; production omits it and uses the guarded client. */
  fetchTransport?: ImageTransport;
}

export async function readVisionSettings(reader: SettingsReader): Promise<VisionSettings> {
  return {
    enabled: await reader.getBoolean('AI_Vision_Enabled'),
    maxBytes: await reader.getInt('AI_Vision_Max_Bytes'),
    maxImages: await reader.getInt('AI_Vision_Max_Images'),
  };
}

interface CustomImageSource {
  name: string;
  file: string;
  mime: string;
}

function customEmojiSources(db: DB): Map<string, CustomImageSource> {
  const map = new Map<string, CustomImageSource>();
  for (const emoji of listCustomEmoji(db)) {
    const file = getCustomEmojiFile(db, emoji.id);
    if (!file) continue;
    const source: CustomImageSource = {
      name: emoji.name,
      file: file.file,
      mime: file.mime,
    };
    map.set(emoji.name.toLowerCase(), source);
    for (const alias of emoji.aliases) map.set(alias.toLowerCase(), source);
  }
  return map;
}

function isAutomated(message: Message, botId: string | null): boolean {
  return message.author.id === botId || message.author.username.toLowerCase() === 'system';
}

type BodyCandidate =
  | { start: number; kind: 'emoji'; name: string }
  | { start: number; kind: 'url'; href: string };

function bodyCandidates(
  message: Message,
  custom: Map<string, CustomImageSource>,
  botId: string | null,
): BodyCandidate[] {
  if (isAutomated(message, botId)) return [];
  const candidates: BodyCandidate[] = [];
  for (const match of findShortcodeMatches(message.body)) {
    if (custom.has(match.name)) {
      candidates.push({ start: match.start, kind: 'emoji', name: match.name });
    }
  }
  for (const link of findRichLinks(message.body)) {
    if (!/^https?:\/\//i.test(link.href)) continue;
    candidates.push({ start: link.start, kind: 'url', href: link.href });
  }
  candidates.sort((left, right) => {
    if (left.start !== right.start) return left.start - right.start;
    return left.kind === 'emoji' ? -1 : 1;
  });
  return candidates;
}

function safeCustomEmojiPath(dir: string, file: string): string | undefined {
  const root = path.join(dir, 'custom-emoji');
  const resolved = path.resolve(root, file);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return undefined;
  return resolved;
}

async function appendVisionImage(
  images: VisionImage[],
  source: string,
  bytes: Uint8Array,
  mime: string,
  maxBytes: number,
): Promise<boolean> {
  const forwarded = await forwardableVisionImage(bytes, mime, maxBytes);
  if (!forwarded) {
    console.warn('vision image skipped: unreadable image');
    return false;
  }
  images.push({
    source,
    dataUrl: `data:${forwarded.mime};base64,${Buffer.from(forwarded.bytes).toString('base64')}`,
  });
  return true;
}

function logFetchFailure(href: string, error: unknown): void {
  let host = 'invalid URL';
  try {
    host = new URL(href).host;
  } catch {
    // Keep the fixed fallback host.
  }
  const reason =
    error instanceof ImageFetchError
      ? error.reason
      : error instanceof Error && error.name === 'AbortError'
        ? 'timeout'
        : 'fetch failed';
  console.warn(`vision image fetch skipped: ${host} (${reason})`);
}

/**
 * Data URLs for the newest eligible images within the byte/image caps. Attachments
 * come first in upload order; human message bodies then add custom emoji and http(s)
 * image URLs in first-appearance order. A URL is fetched at most once per request.
 * Missing rows, standard emoji, refused URLs and failed fetches are skipped.
 */
export async function visionImages(
  db: DB,
  config: AiConfig,
  messages: Message[],
  settings: VisionSettings,
  options: VisionResolveOptions = {},
): Promise<Map<string, VisionImage[]>> {
  const result = new Map<string, VisionImage[]>();
  if (!settings.enabled || settings.maxImages <= 0) return result;
  const dir = config.uploadsDir ?? path.join(process.cwd(), 'uploads');
  const custom = customEmojiSources(db);
  const botId = aiBotId(db);
  const urlCache = new Map<string, { mime: string; bytes: Uint8Array } | null>();
  let count = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    // An automated message is either the assistant's own turn or a system notice.
    // Its attachments are not user-supplied vision input: the assistant's own image
    // replies would come back as image parts on an `assistant` message, which some
    // engines reject, and they would otherwise consume the image cap. Only human
    // turns are scanned for attachments, custom emoji and image URLs.
    if (isAutomated(message, botId)) continue;
    const images: VisionImage[] = [];

    for (const attachment of message.attachments ?? []) {
      if (count >= settings.maxImages) break;
      if (!/^image\//i.test(attachment.mime)) continue;
      if (attachment.size > settings.maxBytes) continue;
      const row = db
        .prepare('SELECT stored_name FROM uploads WHERE id = ?')
        .get(attachment.id) as { stored_name: string } | undefined;
      if (!row) continue;
      try {
        const file = path.join(dir, row.stored_name);
        const stat = fs.statSync(file);
        if (stat.size > settings.maxBytes) continue;
        const data = fs.readFileSync(file);
        if (await appendVisionImage(images, attachment.filename, data, attachment.mime, settings.maxBytes)) {
          count += 1;
        }
      } catch {
        // A missing file is a skipped image, not a failed reply.
      }
    }

    for (const candidate of bodyCandidates(message, custom, botId)) {
      if (count >= settings.maxImages) break;
      if (candidate.kind === 'emoji') {
        const source = custom.get(candidate.name);
        if (!source) continue;
        const file = safeCustomEmojiPath(dir, source.file);
        if (!file) continue;
        try {
          const stat = fs.statSync(file);
          if (stat.size > settings.maxBytes) continue;
          const data = fs.readFileSync(file);
          if (await appendVisionImage(images, `:${candidate.name}:`, data, source.mime, settings.maxBytes)) {
            count += 1;
          }
        } catch {
          // A missing emoji file is skipped, not a failed reply.
        }
        continue;
      }

      let fetched = urlCache.get(candidate.href);
      if (fetched === undefined) {
        try {
          const image = await fetchGuardedImage(candidate.href, settings.maxBytes, {
            transport: options.fetchTransport,
          });
          fetched = { mime: image.mime, bytes: image.bytes };
        } catch (error) {
          logFetchFailure(candidate.href, error);
          fetched = null;
        }
        urlCache.set(candidate.href, fetched);
      }
      if (!fetched) continue;
      if (await appendVisionImage(images, candidate.href, fetched.bytes, fetched.mime, settings.maxBytes)) {
        count += 1;
      }
    }

    if (images.length > 0) result.set(message.id, images);
    if (count >= settings.maxImages) break;
  }
  return result;
}
