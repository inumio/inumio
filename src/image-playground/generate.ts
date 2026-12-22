import crypto from 'node:crypto';
import { networkFailureDetail } from './network.js';
import { buildWorkflowGraph, type WorkflowTemplate } from './templates.js';
import type { ImageWorkflowSettings } from '../shared/image-playground.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

export interface GenerateImageOptions {
  baseUrl: string;
  prompt: string;
  /** The bundled graph this generation writes into. */
  template: WorkflowTemplate;
  /** The settings that graph is built with, already merged with any user overrides. */
  settings: ImageWorkflowSettings;
  /** Omitted means a random seed in the settings' supported range. */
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
  /** True when ComfyUI said a model file is missing, so the cached model list is stale. */
  readonly modelMissing: boolean;

  constructor(message: string, timedOut = false, modelMissing = false) {
    super(message);
    this.name = 'ImageGenerationError';
    this.timedOut = timedOut;
    this.modelMissing = modelMissing;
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

function seedForRequest(seed: number | undefined, settings: ImageWorkflowSettings): number {
  if (seed === undefined) {
    return crypto.randomInt(settings.seedMax + 1);
  }
  if (!Number.isInteger(seed) || seed < settings.seedMin || seed > settings.seedMax) {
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

const MODEL_NODE_TYPES = new Set(['CheckpointLoaderSimple', 'VAELoader', 'CheckpointLoader', 'LoraLoader']);

/**
 * ComfyUI words a missing model in several ways: a validation rejection says the value is
 * "not in list", a loader exception says it "cannot find" or "failed to load" the file.
 * All of them mean the same thing to an admin: the model list is out of date.
 */
function mentionsMissingFile(value: string): boolean {
  return /not found|does not exist|no such file|missing file|cannot (?:be )?find|not in list|not in \[|is not in|failed to load/i.test(
    value,
  );
}

/**
 * ComfyUI rejects a workflow with a per-node error report. Those node ids and reasons are
 * the only way an admin can fix a saved configuration, so they are carried into the
 * message instead of a generic failure.
 */
function describePromptRejection(payload: unknown): { detail: string; modelMissing: boolean } | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  const parts: string[] = [];
  let modelMissing = false;
  const error = record.error;
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const info = error as Record<string, unknown>;
    const message = typeof info.message === 'string' ? info.message : '';
    const details = typeof info.details === 'string' ? info.details : '';
    const extra = info.extra_info && typeof info.extra_info === 'object'
      ? (info.extra_info as Record<string, unknown>)
      : undefined;
    const bad = Array.isArray(extra?.bad_inputs) ? (extra?.bad_inputs as unknown[]) : [];
    const joined = [message, details, bad.length ? `inputs: ${bad.join(', ')}` : ''].filter(Boolean).join(' — ');
    if (joined) parts.push(joined);
    if (message && mentionsMissingFile(message)) modelMissing = true;
  }
  const nodeErrors = record.node_errors;
  if (nodeErrors && typeof nodeErrors === 'object' && !Array.isArray(nodeErrors)) {
    for (const [nodeId, entry] of Object.entries(nodeErrors as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const node = entry as Record<string, unknown>;
      const classType = typeof node.class_type === 'string' ? node.class_type : '';
      const errors = Array.isArray(node.errors) ? (node.errors as unknown[]) : [];
      for (const item of errors) {
        if (!item || typeof item !== 'object') continue;
        const problem = item as Record<string, unknown>;
        const message = typeof problem.message === 'string' ? problem.message : '';
        const details = typeof problem.details === 'string' ? problem.details : '';
        if (!message && !details) continue;
        parts.push(`node ${nodeId}${classType ? ` (${classType})` : ''}: ${[message, details].filter(Boolean).join(' — ')}`);
        if (MODEL_NODE_TYPES.has(classType) && mentionsMissingFile(`${message} ${details}`)) modelMissing = true;
      }
    }
  }
  if (parts.length === 0) return undefined;
  return { detail: parts.slice(0, 3).join('; '), modelMissing };
}

/** The execution-time failure report ComfyUI leaves in the job's history entry. */
function describeExecutionFailure(job: Record<string, any>): { detail: string; modelMissing: boolean } | undefined {
  const messages: unknown[] = [];
  const statusMessages = job?.status?.messages;
  if (Array.isArray(statusMessages)) messages.push(...statusMessages);
  const topLevel = job?.messages;
  if (Array.isArray(topLevel)) messages.push(...topLevel);
  const parts: string[] = [];
  let modelMissing = false;
  for (const message of messages) {
    if (!Array.isArray(message)) continue;
    const [kind, detail] = message;
    if (!detail || typeof detail !== 'object') continue;
    const info = detail as Record<string, unknown>;
    const nodeType = typeof info.node_type === 'string' ? info.node_type : '';
    const nodeId = typeof info.node_id === 'string' || typeof info.node_id === 'number' ? String(info.node_id) : '';
    const exception = typeof info.exception_message === 'string' ? info.exception_message : '';
    const type = typeof info.exception_type === 'string' ? info.exception_type : '';
    if (exception) {
      parts.push(
        `node ${nodeId || '?'}${nodeType ? ` (${nodeType})` : ''} stopped: ${exception}`,
      );
      if ((MODEL_NODE_TYPES.has(nodeType) || mentionsMissingFile(exception)) && mentionsMissingFile(exception)) {
        modelMissing = true;
      }
    } else if (kind === 'execution_interrupted') {
      parts.push('the image service interrupted this job');
    } else if (type) {
      parts.push(`node ${nodeId || '?'}${nodeType ? ` (${nodeType})` : ''} stopped: ${type}`);
    }
  }
  if (parts.length === 0) {
    const status = job?.status?.status_details;
    if (typeof status === 'string' && status.trim()) parts.push(status.trim());
  }
  if (parts.length === 0) return undefined;
  return { detail: parts.slice(0, 2).join('; '), modelMissing };
}

/**
 * Run one prompt through a prepared ComfyUI workflow. This module knows nothing about
 * rooms, chat messages, uploads or the assistant account: it is given the graph, the
 * settings it was built from, and where to send them.
 */
export async function generateImage(options: GenerateImageOptions): Promise<GeneratedImage> {
  const { settings, template } = options;
  const base = options.baseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new ImageGenerationError('the ComfyUI URL is not configured');
  const prompt = options.prompt.trim();
  if (!prompt) throw new ImageGenerationError('the prompt is empty');
  const seed = seedForRequest(options.seed, settings);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? settings.timeoutSeconds * 1000;
  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(1, deadline - Date.now());
  const timedFetch = (url: string, init: RequestInit = {}): Promise<Response> =>
    fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(Math.min(remaining(), 30_000)),
    });

  // A graph this build cannot run is a configuration problem, not a network one. Building
  // it outside the try below keeps its own wording instead of a misleading "could not be
  // reached", and the routes already state it as a failure an administrator can act on.
  const prepared = buildWorkflowGraph(template, settings, prompt, seed);

  try {
    const started = await fetchImpl(`${base}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: prepared.graph }),
      signal: AbortSignal.timeout(Math.min(remaining(), 20_000)),
    });
    if (!started.ok) {
      let rejection: unknown;
      try {
        rejection = (await started.json()) as unknown;
      } catch {
        rejection = undefined;
      }
      const described = describePromptRejection(rejection);
      if (described) {
        throw new ImageGenerationError(
          `The image service rejected this workflow (HTTP ${started.status}): ${described.detail}`,
          false,
          described.modelMissing,
        );
      }
      throw new ImageGenerationError(`The image service returned an error (HTTP ${started.status}).`);
    }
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
        const described = describeExecutionFailure(job);
        throw new ImageGenerationError(
          described
            ? `The image service could not generate this image: ${described.detail}`
            : 'The image service could not generate this image.',
          false,
          described?.modelMissing ?? false,
        );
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
