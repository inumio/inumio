import crypto from 'node:crypto';
import { networkFailureDetail } from './network.js';
import { imageWorkflowSettings, workflowForGeneration } from './workflows.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

export interface GenerateImageOptions {
  baseUrl: string;
  prompt: string;
  /** Omitted means a random seed in the workflow's supported range. */
  seed?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface GeneratedImage {
  bytes: Buffer;
  seed: number;
  width: number;
  height: number;
  prompt: string;
}

export class ImageGenerationError extends Error {
  readonly timedOut: boolean;

  constructor(message: string, timedOut = false) {
    super(message);
    this.name = 'ImageGenerationError';
    this.timedOut = timedOut;
  }
}

function isPng(bytes: Buffer): boolean {
  return bytes.length >= 24 && PNG_MAGIC.every((value, index) => bytes[index] === value);
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 1 || height < 1 || width > 16384 || height > 16384) {
    throw new ImageGenerationError('The image service returned an image with unusable dimensions.');
  }
  return { width, height };
}

function seedForRequest(seed: number | undefined): number {
  const metadata = imageWorkflowSettings();
  if (seed === undefined) {
    return crypto.randomInt(metadata.seedMax + 1);
  }
  if (!Number.isInteger(seed) || seed < metadata.seedMin || seed > metadata.seedMax) {
    throw new ImageGenerationError('the seed is outside the supported range');
  }
  return seed;
}

async function responseBytes(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    throw new ImageGenerationError('The image service returned an image that is too large.');
  }
  const stream = response.body;
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    const chunk = result.value;
    size += chunk.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new ImageGenerationError('The image service returned an image that is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Run one prompt through the bundled ComfyUI workflow. This module knows nothing about
 * rooms, chat messages, uploads or the assistant account.
 */
export async function generateImage(options: GenerateImageOptions): Promise<GeneratedImage> {
  const metadata = imageWorkflowSettings();
  const base = options.baseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new ImageGenerationError('the ComfyUI URL is not configured');
  const prompt = options.prompt.trim();
  if (!prompt) throw new ImageGenerationError('the prompt is empty');
  const seed = seedForRequest(options.seed);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? metadata.timeoutSeconds * 1000;
  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(1, deadline - Date.now());
  const timedFetch = (url: string, init: RequestInit = {}): Promise<Response> =>
    fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(Math.min(remaining(), 30_000)),
    });

  try {
    const prepared = workflowForGeneration(prompt, seed);
    const started = await fetchImpl(`${base}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: prepared.graph }),
      signal: AbortSignal.timeout(Math.min(remaining(), 20_000)),
    });
    if (!started.ok) throw new ImageGenerationError(`The image service returned an error (HTTP ${started.status}).`);
    const queued = (await started.json()) as { prompt_id?: unknown };
    const id = typeof queued.prompt_id === 'string' ? queued.prompt_id : '';
    if (!id) throw new ImageGenerationError('The image service did not start a job.');

    let image: { filename: string; subfolder: string; type: string } | undefined;
    let firstPoll = true;
    while (Date.now() < deadline) {
      if (!firstPoll) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000, remaining())));
      }
      firstPoll = false;
      if (Date.now() >= deadline) break;
      const history = await timedFetch(`${base}/history/${encodeURIComponent(id)}`);
      if (!history.ok) continue;
      const payload = (await history.json()) as Record<string, any>;
      const job = payload[id];
      if (!job) continue;
      if (job.status?.status_str === 'error') {
        throw new ImageGenerationError('The image service could not generate this image.');
      }
      const candidate = job.outputs?.[prepared.outputNode]?.images?.[0];
      if (candidate && typeof candidate.filename === 'string') {
        image = {
          filename: candidate.filename,
          subfolder: typeof candidate.subfolder === 'string' ? candidate.subfolder : '',
          type: typeof candidate.type === 'string' ? candidate.type : 'output',
        };
        break;
      }
    }
    if (!image) throw new ImageGenerationError('The image service did not finish in time. Try again in a moment.', true);

    const view =
      `${base}/view?filename=${encodeURIComponent(image.filename)}` +
      `&subfolder=${encodeURIComponent(image.subfolder)}&type=${encodeURIComponent(image.type)}`;
    const bytesResponse = await timedFetch(view);
    if (!bytesResponse.ok) {
      throw new ImageGenerationError(`The image service returned an error (HTTP ${bytesResponse.status}).`);
    }
    const bytes = await responseBytes(bytesResponse);
    if (!isPng(bytes)) throw new ImageGenerationError('The image service returned an unusable image.');
    const dimensions = pngDimensions(bytes);
    return {
      bytes,
      seed,
      width: dimensions.width,
      height: dimensions.height,
      prompt,
    };
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error;
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ImageGenerationError('The image service did not answer in time. Try again in a moment.', true);
    }
    throw new ImageGenerationError(
      `The image service could not be reached — ${networkFailureDetail(error)}.`,
    );
  }
}
