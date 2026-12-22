import fs from 'node:fs';
import type { ImageWorkflowSettings } from '../shared/image-playground.js';

/**
 * Bundled ComfyUI graphs this build can execute. A request never names a graph or a
 * path: only this closed registry can reach ComfyUI, and every value written into a
 * graph has already been validated against a profile.
 *
 * A template declares which node owns each knob plus the two optional rewrites the
 * profile can ask for: a clip-skip layer, and dropping the VAE loader in favour of the
 * checkpoint's own VAE. Both rewrites are explicit node ids and rewires, so the graph
 * that leaves this module is always the graph the admin meant.
 */

export interface WorkflowGraphNode {
  class_type?: unknown;
  inputs?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export type WorkflowGraph = Record<string, WorkflowGraphNode>;

/** A ComfyUI link: [node id, output index]. */
export type WorkflowLink = [string, number];

export type WorkflowKnob =
  | 'checkpoint'
  | 'vae'
  | 'width'
  | 'height'
  | 'steps'
  | 'cfg'
  | 'samplerName'
  | 'scheduler'
  | 'denoise'
  | 'negativePrompt'
  | 'clipSkip';

export interface WorkflowTemplate {
  id: string;
  label: string;
  /** File name inside the templates directory. */
  file: string;
  /** Knobs this graph can actually carry; the profile may not set anything else. */
  knobs: readonly WorkflowKnob[];
  nodes: {
    checkpoint: string;
    vae: string;
    positive: string;
    negative: string;
    latent: string;
    sampler: string;
    decode: string;
    output: string;
    /** Reserved id for the optional CLIPSetLastLayer node. */
    clipSkip: string;
  };
  /** Checkpoint output index that carries the clip, and the VAE. */
  clipOutput: number;
  vaeOutput: number;
}

export class ImageWorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageWorkflowError';
  }
}

const NODE_CLASSES = {
  checkpoint: 'CheckpointLoaderSimple',
  vae: 'VAELoader',
  positive: 'CLIPTextEncode',
  negative: 'CLIPTextEncode',
  latent: 'EmptyLatentImage',
  sampler: 'KSampler',
  decode: 'VAEDecode',
  output: 'SaveImage',
  clipSkip: 'CLIPSetLastLayer',
} as const;

const SDXL_TXT2IMG: WorkflowTemplate = {
  id: 'sdxl-txt2img',
  label: 'Stable Diffusion txt2img (SD 1.5 / SDXL family)',
  file: 'sdxl-txt2img.json',
  knobs: [
    'checkpoint',
    'vae',
    'width',
    'height',
    'steps',
    'cfg',
    'samplerName',
    'scheduler',
    'denoise',
    'negativePrompt',
    'clipSkip',
  ],
  nodes: {
    checkpoint: '1',
    vae: '2',
    positive: '3',
    negative: '4',
    latent: '5',
    sampler: '6',
    decode: '7',
    output: '8',
    clipSkip: '9',
  },
  clipOutput: 1,
  vaeOutput: 0,
};

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [SDXL_TXT2IMG];

export const DEFAULT_TEMPLATE_ID = SDXL_TXT2IMG.id;

export function workflowTemplate(id: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((template) => template.id === id);
}

export function defaultWorkflowTemplate(): WorkflowTemplate {
  const template = WORKFLOW_TEMPLATES[0];
  if (!template) throw new ImageWorkflowError('no image workflow template is bundled');
  return template;
}

function isLink(value: unknown): value is WorkflowLink {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'string' &&
    typeof value[1] === 'number'
  );
}

function requireNode(
  graph: WorkflowGraph,
  id: string,
  expectedClass: string,
  role: string,
  templateId: string,
): WorkflowGraphNode {
  const node = graph[id];
  if (!node) throw new ImageWorkflowError(`workflow ${templateId} is missing its ${role} node`);
  if (node.class_type !== expectedClass) {
    throw new ImageWorkflowError(
      `workflow ${templateId} node ${id} is a ${String(node.class_type)} where ${role} needs ${expectedClass}`,
    );
  }
  if (!node.inputs || typeof node.inputs !== 'object') {
    throw new ImageWorkflowError(`workflow ${templateId} node ${id} has no inputs`);
  }
  return node;
}

function requireString(node: WorkflowGraphNode, field: string, templateId: string): string {
  const value = node.inputs?.[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ImageWorkflowError(`workflow ${templateId} input ${field} is not a non-empty string`);
  }
  return value;
}

function requireNumber(node: WorkflowGraphNode, field: string, templateId: string): number {
  const value = node.inputs?.[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ImageWorkflowError(`workflow ${templateId} input ${field} is not a number`);
  }
  return value;
}

/**
 * Structural check for a graph that is about to be submitted. It proves the wiring the
 * profile asked for is really in the graph, so a mismatch is reported here with the node
 * named instead of failing inside ComfyUI's executor.
 */
export function validateWorkflowGraph(
  template: WorkflowTemplate,
  graph: WorkflowGraph,
): { outputNode: string } {
  const { nodes } = template;
  const checkpoint = requireNode(graph, nodes.checkpoint, NODE_CLASSES.checkpoint, 'checkpoint', template.id);
  const positive = requireNode(graph, nodes.positive, NODE_CLASSES.positive, 'positive prompt', template.id);
  const negative = requireNode(graph, nodes.negative, NODE_CLASSES.negative, 'negative prompt', template.id);
  const latent = requireNode(graph, nodes.latent, NODE_CLASSES.latent, 'latent size', template.id);
  const sampler = requireNode(graph, nodes.sampler, NODE_CLASSES.sampler, 'sampler', template.id);
  const decode = requireNode(graph, nodes.decode, NODE_CLASSES.decode, 'vae decode', template.id);
  const output = requireNode(graph, nodes.output, NODE_CLASSES.output, 'save image', template.id);

  requireString(checkpoint, 'ckpt_name', template.id);
  requireString(positive, 'text', template.id);
  requireString(negative, 'text', template.id);

  const width = requireNumber(latent, 'width', template.id);
  const height = requireNumber(latent, 'height', template.id);
  for (const [field, value] of [
    ['width', width],
    ['height', height],
  ] as const) {
    if (!Number.isInteger(value) || value < 8 || value > 16384 || value % 8 !== 0) {
      throw new ImageWorkflowError(
        `workflow ${template.id} ${field} is ${value}, which ComfyUI cannot sample`,
      );
    }
  }

  requireNumber(sampler, 'seed', template.id);
  const steps = requireNumber(sampler, 'steps', template.id);
  if (!Number.isInteger(steps) || steps < 1) {
    throw new ImageWorkflowError(`workflow ${template.id} steps is ${steps}`);
  }
  requireNumber(sampler, 'cfg', template.id);
  requireString(sampler, 'sampler_name', template.id);
  requireString(sampler, 'scheduler', template.id);
  const denoise = requireNumber(sampler, 'denoise', template.id);
  if (denoise < 0 || denoise > 1) {
    throw new ImageWorkflowError(`workflow ${template.id} denoise is ${denoise}`);
  }

  // The VAE loader is optional: with no VAE chosen the decode node reads the checkpoint's.
  const vaeNode = graph[nodes.vae];
  if (vaeNode) {
    requireNode(graph, nodes.vae, NODE_CLASSES.vae, 'vae loader', template.id);
    requireString(vaeNode, 'vae_name', template.id);
  }

  const clipSkipNode = graph[nodes.clipSkip];
  if (clipSkipNode) {
    requireNode(graph, nodes.clipSkip, NODE_CLASSES.clipSkip, 'clip skip', template.id);
    const stop = requireNumber(clipSkipNode, 'stop_at_clip_layer', template.id);
    if (!Number.isInteger(stop) || stop >= 0) {
      throw new ImageWorkflowError(
        `workflow ${template.id} stop_at_clip_layer is ${stop}, which must be a negative layer`,
      );
    }
  }

  const links: Array<[string, string, unknown]> = [
    [nodes.positive, 'clip', positive.inputs?.clip],
    [nodes.negative, 'clip', negative.inputs?.clip],
    [nodes.sampler, 'model', sampler.inputs?.model],
    [nodes.sampler, 'positive', sampler.inputs?.positive],
    [nodes.sampler, 'negative', sampler.inputs?.negative],
    [nodes.sampler, 'latent_image', sampler.inputs?.latent_image],
    [nodes.decode, 'samples', decode.inputs?.samples],
    [nodes.decode, 'vae', decode.inputs?.vae],
    [nodes.output, 'images', output.inputs?.images],
  ];
  for (const [nodeId, field, value] of links) {
    if (!isLink(value)) {
      throw new ImageWorkflowError(`workflow ${template.id} node ${nodeId} input ${field} is not a link`);
    }
    const [target] = value;
    if (!graph[target]) {
      throw new ImageWorkflowError(
        `workflow ${template.id} node ${nodeId} input ${field} points at node ${target}, which does not exist`,
      );
    }
  }

  const clipLink = positive.inputs?.clip;
  if (isLink(clipLink)) {
    const expectedClipSource = clipSkipNode ? nodes.clipSkip : nodes.checkpoint;
    if (clipLink[0] !== expectedClipSource) {
      throw new ImageWorkflowError(
        `workflow ${template.id} positive prompt reads clip from node ${clipLink[0]} instead of ${expectedClipSource}`,
      );
    }
  }
  const decodeVae = decode.inputs?.vae;
  if (isLink(decodeVae)) {
    const expectedVaeSource = vaeNode ? nodes.vae : nodes.checkpoint;
    if (decodeVae[0] !== expectedVaeSource) {
      throw new ImageWorkflowError(
        `workflow ${template.id} decode reads the vae from node ${decodeVae[0]} instead of ${expectedVaeSource}`,
      );
    }
  }

  return { outputNode: nodes.output };
}

const GRAPH_CACHE = new Map<string, WorkflowGraph>();

/** Read a bundled template graph once and prove it still matches its declaration. */
export function templateGraph(template: WorkflowTemplate): WorkflowGraph {
  const cached = GRAPH_CACHE.get(template.id);
  if (cached) return cached;
  const file = new URL(`./templates/${template.file}`, import.meta.url);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new ImageWorkflowError(
      `image workflow template ${template.id} could not be read — ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ImageWorkflowError(`image workflow template ${template.id} is not a JSON graph`);
  }
  const graph = structuredClone(parsed as WorkflowGraph);
  if (graph[template.nodes.clipSkip]) {
    throw new ImageWorkflowError(
      `image workflow template ${template.id} already contains the reserved clip skip node ${template.nodes.clipSkip}`,
    );
  }
  // Prove both optional shapes of the shipped graph before anything can use it. The
  // cached copy stays the untouched template.
  validateWorkflowGraph(template, withOptionalNodes(template, structuredClone(graph), { vae: '', clipSkip: 0 }));
  validateWorkflowGraph(
    template,
    withOptionalNodes(template, structuredClone(graph), { vae: 'any.vae.safetensors', clipSkip: 2 }),
  );
  GRAPH_CACHE.set(template.id, graph);
  return graph;
}

function setLink(node: WorkflowGraphNode, field: string, link: WorkflowLink): void {
  if (!node.inputs) node.inputs = {};
  node.inputs[field] = [link[0], link[1]];
}

/**
 * Apply the two optional rewrites a profile can ask for. Kept separate from the overlay
 * so the template check can run it with the neutral settings.
 */
function withOptionalNodes(
  template: WorkflowTemplate,
  graph: WorkflowGraph,
  settings: { vae: string; clipSkip: number },
): WorkflowGraph {
  const { nodes } = template;
  const checkpoint = graph[nodes.checkpoint];
  const positive = graph[nodes.positive];
  const negative = graph[nodes.negative];
  const decode = graph[nodes.decode];

  if (settings.vae.trim() === '') {
    delete graph[nodes.vae];
    if (decode?.inputs) setLink(decode, 'vae', [nodes.checkpoint, template.vaeOutput]);
  } else if (!graph[nodes.vae]) {
    throw new ImageWorkflowError(
      `workflow ${template.id} cannot load vae "${settings.vae}": the graph has no vae loader`,
    );
  }

  if (settings.clipSkip > 0) {
    const clipSource: WorkflowLink = [nodes.clipSkip, 0];
    graph[nodes.clipSkip] = {
      class_type: NODE_CLASSES.clipSkip,
      _meta: { title: `clip skip ${settings.clipSkip}` },
      inputs: { clip: [nodes.checkpoint, template.clipOutput], stop_at_clip_layer: -settings.clipSkip },
    };
    if (positive?.inputs) setLink(positive, 'clip', clipSource);
    if (negative?.inputs) setLink(negative, 'clip', clipSource);
  } else {
    delete graph[nodes.clipSkip];
    if (positive?.inputs) setLink(positive, 'clip', [nodes.checkpoint, template.clipOutput]);
    if (negative?.inputs) setLink(negative, 'clip', [nodes.checkpoint, template.clipOutput]);
  }
  return graph;
}

export interface PreparedWorkflow {
  graph: WorkflowGraph;
  outputNode: string;
}

/**
 * The graph for one generation: a fresh copy of the template, the profile's knobs, and
 * this request's prompt and seed. Validated before it is ever submitted.
 */
export function buildWorkflowGraph(
  template: WorkflowTemplate,
  settings: ImageWorkflowSettings,
  prompt: string,
  seed: number,
): PreparedWorkflow {
  const graph = structuredClone(templateGraph(template));
  const { nodes } = template;
  const checkpoint = graph[nodes.checkpoint];
  const positive = graph[nodes.positive];
  const negative = graph[nodes.negative];
  const latent = graph[nodes.latent];
  const sampler = graph[nodes.sampler];
  if (!checkpoint?.inputs || !positive?.inputs || !negative?.inputs || !latent?.inputs || !sampler?.inputs) {
    throw new ImageWorkflowError(`workflow ${template.id} is missing the nodes the profile writes to`);
  }

  checkpoint.inputs.ckpt_name = settings.modelName;
  const vaeNode = graph[nodes.vae];
  if (vaeNode?.inputs) vaeNode.inputs.vae_name = settings.vaeName;
  positive.inputs.text = prompt;
  negative.inputs.text = settings.negativePrompt;
  latent.inputs.width = settings.width;
  latent.inputs.height = settings.height;
  latent.inputs.batch_size = 1;
  sampler.inputs.seed = seed;
  sampler.inputs.steps = settings.steps;
  sampler.inputs.cfg = settings.cfg;
  sampler.inputs.sampler_name = settings.samplerName;
  sampler.inputs.scheduler = settings.scheduler;
  sampler.inputs.denoise = settings.denoise;

  withOptionalNodes(template, graph, { vae: settings.vaeName, clipSkip: settings.clipSkip });
  const { outputNode } = validateWorkflowGraph(template, graph);
  return { graph, outputNode };
}
