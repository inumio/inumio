import fs from 'node:fs';
import type { ImageWorkflowSettings } from '../shared/image-playground.js';

/**
 * The workflows this build can execute. The admin page may name them, but a request
 * never supplies a path: only this closed registry can reach ComfyUI.
 */
export interface ImageWorkflowDefinition {
  metadata: ImageWorkflowSettings;
  file: string;
}

interface GraphNode {
  class_type?: unknown;
  inputs?: Record<string, unknown>;
}

type WorkflowGraph = Record<string, GraphNode>;

interface WorkflowNodes {
  checkpoint: string;
  vae: string;
  positive: string;
  negative: string;
  latent: string;
  sampler: string;
  output: string;
}

interface BundledWorkflow {
  definition: ImageWorkflowDefinition;
  nodes: WorkflowNodes;
}

const SEED_MIN = 0;
const SEED_MAX = 2_147_483_647;
const TIMEOUT_SECONDS = 120;

const REALVISXL: BundledWorkflow = {
  definition: {
    metadata: {
      name: 'realvisxl-v5-1024',
      label: 'RealVisXL V5 · 1024',
      modelName: 'RealVisXL_V5.0_fp16.safetensors',
      vaeName: 'sdxl_vae_fp16fix.safetensors',
      width: 1024,
      height: 1024,
      steps: 30,
      cfg: 7,
      samplerName: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 1,
      negativePrompt: 'blurry, low resolution, text, letters, watermark, signature',
      seedMin: SEED_MIN,
      seedMax: SEED_MAX,
      outputFormat: 'PNG',
      timeoutSeconds: TIMEOUT_SECONDS,
    },
    file: 'realvisxl-v5-1024.json',
  },
  nodes: {
    checkpoint: '1',
    vae: '2',
    positive: '3',
    negative: '4',
    latent: '5',
    sampler: '6',
    output: '8',
  },
};

const WORKFLOWS: ReadonlyArray<BundledWorkflow> = [REALVISXL];

function textInput(node: GraphNode | undefined, field: string, fallback: string): string {
  const value = node?.inputs?.[field];
  return typeof value === 'string' ? value : fallback;
}

function numberInput(node: GraphNode | undefined, field: string, fallback: number): number {
  const value = node?.inputs?.[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * The metadata is authored beside the graph and checked against it when the workflow is
 * read. This keeps the admin display and the executed nodes from drifting apart.
 */
function checkGraph(bundle: BundledWorkflow, graph: WorkflowGraph): void {
  const { metadata } = bundle.definition;
  const { nodes } = bundle;
  const checkpoint = graph[nodes.checkpoint];
  const vae = graph[nodes.vae];
  const positive = graph[nodes.positive];
  const negative = graph[nodes.negative];
  const latent = graph[nodes.latent];
  const sampler = graph[nodes.sampler];
  const output = graph[nodes.output];

  if (
    checkpoint?.class_type !== 'CheckpointLoaderSimple' ||
    vae?.class_type !== 'VAELoader' ||
    positive?.class_type !== 'CLIPTextEncode' ||
    negative?.class_type !== 'CLIPTextEncode' ||
    latent?.class_type !== 'EmptyLatentImage' ||
    sampler?.class_type !== 'KSampler' ||
    output?.class_type !== 'SaveImage'
  ) {
    throw new Error(`image workflow ${metadata.name} no longer has the expected node graph`);
  }

  const expected: Array<[string, unknown, unknown]> = [
    ['model', textInput(checkpoint, 'ckpt_name', ''), metadata.modelName],
    ['vae', textInput(vae, 'vae_name', ''), metadata.vaeName],
    ['width', numberInput(latent, 'width', 0), metadata.width],
    ['height', numberInput(latent, 'height', 0), metadata.height],
    ['steps', numberInput(sampler, 'steps', 0), metadata.steps],
    ['cfg', numberInput(sampler, 'cfg', 0), metadata.cfg],
    ['sampler', textInput(sampler, 'sampler_name', ''), metadata.samplerName],
    ['scheduler', textInput(sampler, 'scheduler', ''), metadata.scheduler],
    ['denoise', numberInput(sampler, 'denoise', 0), metadata.denoise],
    ['negative prompt', textInput(negative, 'text', ''), metadata.negativePrompt],
  ];
  for (const [field, actual, declared] of expected) {
    if (actual !== declared) {
      throw new Error(`image workflow ${metadata.name} has a mismatched ${field}`);
    }
  }
}

function loadGraph(bundle: BundledWorkflow): WorkflowGraph {
  const file = new URL(`./workflows/${bundle.definition.file}`, import.meta.url);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`image workflow ${bundle.definition.metadata.name} is not a JSON graph`);
  }
  const graph = parsed as WorkflowGraph;
  checkGraph(bundle, graph);
  return graph;
}

const CURRENT = (() => {
  const definition = WORKFLOWS[0];
  if (!definition) throw new Error('no image workflow is bundled');
  return { definition, graph: loadGraph(definition) };
})();

export function imageWorkflowSettings(): ImageWorkflowSettings {
  return { ...CURRENT.definition.definition.metadata };
}

/** A fresh graph with only the prompt text and seed overlaid. */
export function workflowForGeneration(
  prompt: string,
  seed: number,
): { graph: WorkflowGraph; outputNode: string } {
  const graph = JSON.parse(JSON.stringify(CURRENT.graph)) as WorkflowGraph;
  const { nodes } = CURRENT.definition;
  const positive = graph[nodes.positive];
  const sampler = graph[nodes.sampler];
  if (!positive?.inputs || !sampler?.inputs) {
    throw new Error('image workflow is missing its prompt or sampler node');
  }
  positive.inputs.text = prompt;
  sampler.inputs.seed = seed;
  return { graph, outputNode: nodes.output };
}

export function workflowName(): string {
  return CURRENT.definition.definition.metadata.name;
}
