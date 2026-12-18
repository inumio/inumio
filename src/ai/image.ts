import fs from 'node:fs';
import type { AiConfig } from '../server/config.js';

const WORKFLOW_URL = new URL('./workflows/realvisxl-v5-1024.json', import.meta.url);
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

export interface GeneratedImage {
  bytes: Buffer;
  seed: number;
  filename: string;
  prompt: string;
}

function loadWorkflow(): Record<string, any> {
  return JSON.parse(fs.readFileSync(WORKFLOW_URL, 'utf8')) as Record<string, any>;
}

function clampSeed(seed: number): number {
  if (!Number.isFinite(seed)) return 0;
  return Math.min(2_147_483_647, Math.max(0, Math.trunc(seed)));
}

function isPng(bytes: Buffer): boolean {
  return bytes.length >= 8 && PNG_MAGIC.every((value, index) => bytes[index] === value);
}

/**
 * The pinned RealVisXL workflow, with only node 3 (positive prompt) and node 6 (seed)
 * changed. ComfyUI is polled; no websocket.
 */
export async function generateImage(
  config: AiConfig,
  prompt: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 120_000,
): Promise<GeneratedImage> {
  if (!config.imageEnabled) throw new Error('AI_Image_Enabled is false');
  const base = config.imageBaseUrl.replace(/\/+$/, '');
  const seed = clampSeed(Math.floor(Math.random() * 2_147_483_647));
  const graph = loadWorkflow();
  const positive = graph['3'];
  const sampler = graph['6'];
  if (!positive?.inputs || !sampler?.inputs) throw new Error('the pinned workflow is missing nodes');
  positive.inputs.text = prompt;
  sampler.inputs.seed = seed;

  const started = await fetchImpl(`${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!started.ok) throw new Error(`ComfyUI /prompt HTTP ${started.status}`);
  const queued = (await started.json()) as { prompt_id?: unknown };
  const id = typeof queued.prompt_id === 'string' ? queued.prompt_id : '';
  if (!id) throw new Error('ComfyUI did not name the job it started');

  const deadline = Date.now() + timeoutMs;
  let image: { filename: string; subfolder: string; type: string } | undefined;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const history = await fetchImpl(`${base}/history/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!history.ok) continue;
    const payload = (await history.json()) as Record<string, any>;
    const job = payload[id];
    if (!job) continue;
    if (job.status?.status_str === 'error') {
      throw new Error('ComfyUI reported a failed job');
    }
    const candidate = job.outputs?.['8']?.images?.[0];
    if (candidate && typeof candidate.filename === 'string') {
      image = {
        filename: candidate.filename,
        subfolder: typeof candidate.subfolder === 'string' ? candidate.subfolder : '',
        type: typeof candidate.type === 'string' ? candidate.type : 'output',
      };
      break;
    }
  }
  if (!image) throw new Error('ComfyUI did not finish the image in time');

  const view = `${base}/view?filename=${encodeURIComponent(image.filename)}&subfolder=${encodeURIComponent(image.subfolder)}&type=${encodeURIComponent(image.type)}`;
  const bytesResponse = await fetchImpl(view, { signal: AbortSignal.timeout(30_000) });
  if (!bytesResponse.ok) throw new Error(`ComfyUI /view HTTP ${bytesResponse.status}`);
  const bytes = Buffer.from(await bytesResponse.arrayBuffer());
  if (!isPng(bytes)) throw new Error('ComfyUI returned something that is not a PNG');
  return { bytes, seed, filename: image.filename, prompt };
}
