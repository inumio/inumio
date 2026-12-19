import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AiConfig } from '../server/config.js';
import type { DB } from '../server/db.js';
import { createUpload, insertMessage, type StoredUpload } from '../server/store.js';
import type { Message, PublicUser, Room } from '../shared/types.js';
import { generateImage, type GeneratedImage } from './image.js';

export interface ImageReplyOptions {
  /** The app's upload directory; the PNG is written here before the row is created. */
  uploadsDir: string;
  alias?: string | null;
  avatarUrl?: string | null;
  /** The message body beside the image. Defaults to the prompt, as /ai image does. */
  body?: string;
}

export interface ImageReply {
  generated: GeneratedImage;
  upload: StoredUpload;
  message: Message;
}

/**
 * Run the image pipeline once and post its result as the bot: write the PNG, create the
 * upload row, then create and return the message. Shared by /ai image and the prose
 * bridge so both have the same filename, permissions and attachment semantics.
 */
export async function createImageReply(
  db: DB,
  config: AiConfig,
  room: Room,
  bot: PublicUser,
  prompt: string,
  options: ImageReplyOptions,
): Promise<ImageReply> {
  const generated = await generateImage(config, prompt);
  const storedName = `${crypto.randomUUID()}.png`;
  fs.writeFileSync(path.join(options.uploadsDir, storedName), generated.bytes, { mode: 0o600 });
  const upload = createUpload(db, {
    roomId: room.id,
    userId: bot.id,
    filename: `inumio-${generated.seed}.png`,
    mime: 'image/png',
    size: generated.bytes.length,
    storedName,
  });
  const message = insertMessage(db, {
    roomId: room.id,
    userId: bot.id,
    body: options.body ?? generated.prompt,
    uploadIds: [upload.id],
    alias: options.alias ?? null,
    avatarUrl: options.avatarUrl ?? null,
  });
  return { generated, upload, message };
}
