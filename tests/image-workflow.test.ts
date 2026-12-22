import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import { createTestApp, destroyTestApp, login, makeUser, request } from './helpers.js';
import { repoRoot } from '../src/server/config.js';
import {
  buildWorkflowGraph,
  defaultWorkflowTemplate,
  ImageWorkflowError,
  templateGraph,
  validateWorkflowGraph,
  workflowTemplate,
  DEFAULT_TEMPLATE_ID,
  WORKFLOW_TEMPLATES,
  type WorkflowGraph,
} from '../src/image-playground/templates.js';
import {
  DEFAULT_WORKFLOW_PROFILE,
  WORKFLOW_LIMITS,
  applyWorkflowOverrides,
  effectiveLimits,
  effectiveWorkflowSettings,
  getWorkflowProfile,
  missingCheckpointProblem,
  resolutionPresets,
  saveWorkflowProfile,
  suggestLabel,
  workflowOptions,
} from '../src/image-playground/profile.js';
import {
  ComfyDiscoveryError,
  DEFAULT_NEGATIVE_PROMPT,
  fetchComfyResources,
  inspectCheckpoint,
  modelFamilyLabel,
  peekResources,
  recommendFor,
} from '../src/image-playground/comfy.js';
import { generateImage, ImageGenerationError } from '../src/image-playground/generate.js';
import type {
  CheckpointShape,
  ComfyResources,
  ImagePlaygroundAdminPayload,
  ImagePlaygroundBootstrap,
  ImageWorkflowProfile,
  ImageWorkflowSettings,
} from '../src/shared/image-playground.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==';

function profileWith(overrides: Partial<ImageWorkflowProfile> = {}): ImageWorkflowProfile {
  return { ...DEFAULT_WORKFLOW_PROFILE, ...overrides };
}

function settingsWith(overrides: Partial<ImageWorkflowProfile> = {}): ImageWorkflowSettings {
  return effectiveWorkflowSettings(profileWith(overrides), defaultWorkflowTemplate());
}

/** Node definitions shaped like the ones a real ComfyUI advertises at /object_info. */
const CLASSES: Record<string, unknown> = {
  CheckpointLoaderSimple: {
    input: {
      required: {
        ckpt_name: [['realvisxlV50_v50.safetensors', 'v1-5-pruned-emaonly.safetensors'], { default: 'v1-5-pruned-emaonly.safetensors' }],
        'fp_stage': ['AUTO', {}],
      },
    },
  },
  VAELoader: { input: { required: { vae_name: [['sdxl_vae_fp16fix.safetensors'], {}] } } },
  KSampler: {
    input: {
      required: {
        seed: ['INT', { min: 0, max: 18446744073709551615, default: 0 }],
        steps: ['INT', { min: 1, max: 150, default: 20 }],
        cfg: ['FLOAT', { min: 0, max: 30, step: 0.1, default: 8 }],
        sampler_name: [['euler', 'euler_a', 'dpmpp_2m'], { default: 'euler' }],
        scheduler: [['normal', 'karras'], { default: 'karras' }],
        denoise: ['FLOAT', { min: 0, max: 1, step: 0.01, default: 1 }],
        model: ['MODEL', {}],
      },
    },
  },
  EmptyLatentImage: {
    input: {
      required: {
        width: ['INT', { min: 16, max: 4096, step: 8, default: 1024 }],
        height: ['INT', { min: 16, max: 4096, step: 8, default: 1024 }],
        batch_size: ['INT', { min: 1, max: 64, default: 1 }],
      },
    },
  },
};

interface ComfyMock {
  baseUrl: string;
  paths: string[];
  prompts: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

/**
 * A stand-in for ComfyUI: discovery routes, the job routes a generation needs, and the
 * image bytes, each configurable so a test can describe one exact server behaviour.
 */
async function mockComfy(options: {
  classes?: Record<string, unknown>;
  /** Classes the server answers with an empty object, meaning "I do not have this node". */
  unknownClasses?: string[];
  metadata?: Record<string, unknown> | null;
  /** Status and body for POST /prompt, when the workflow should be refused. */
  reject?: { status: number; body: unknown };
  /** Body for GET /history/{id}; defaults to a finished job with one image. */
  history?: unknown;
  /** Serve the PNG at /view, which a successful generation fetches. */
  file?: boolean;
} = {}): Promise<ComfyMock> {
  const paths: string[] = [];
  const prompts: Array<Record<string, unknown>> = [];
  const png = Buffer.from(PNG_BASE64, 'base64');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    paths.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith('/object_info/')) {
      const className = url.pathname.slice('/object_info/'.length);
      if (options.unknownClasses?.includes(className)) return send(200, {});
      const definition = options.classes?.[className];
      if (definition === undefined) return send(404, { error: `no ${className}` });
      return send(200, { [className]: definition });
    }
    if (url.pathname === '/view_metadata/checkpoints') {
      if (options.metadata === undefined || options.metadata === null) {
        return send(404, { error: 'no metadata' });
      }
      return send(200, options.metadata);
    }
    if (url.pathname === '/system_stats') return send(200, {});
    if (req.method === 'POST' && url.pathname === '/prompt') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        prompts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        if (options.reject) return send(options.reject.status, options.reject.body);
        send(200, { prompt_id: 'job-1' });
      });
      return;
    }
    if (url.pathname === '/history/job-1') {
      return send(
        200,
        options.history ?? {
          'job-1': {
            status: { status_str: 'success' },
            outputs: { '8': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
          },
        },
      );
    }
    if (url.pathname === '/view' && options.file !== false) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(png);
      return;
    }
    send(404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    paths,
    prompts,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test("the bundled graph carries the saved configuration into ComfyUI's node format", () => {
  const template = defaultWorkflowTemplate();
  const before = JSON.stringify(templateGraph(template));
  const prepared = buildWorkflowGraph(
    template,
    settingsWith({
      checkpoint: 'juggernautXL_v9.safetensors',
      vae: 'sdxl_vae_fp16fix.safetensors',
      width: 832,
      height: 1216,
      steps: 34,
      cfg: 6.5,
      samplerName: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 0.85,
      negativePrompt: 'blurry, extra fingers',
      clipSkip: 0,
    }),
    'a lighthouse at dawn',
    42,
  );
  const graph = prepared.graph;
  assert.equal(prepared.outputNode, template.nodes.output);
  assert.equal(graph['1']?.class_type, 'CheckpointLoaderSimple');
  assert.equal(graph['1']?.inputs?.ckpt_name, 'juggernautXL_v9.safetensors');
  assert.equal(graph['2']?.inputs?.vae_name, 'sdxl_vae_fp16fix.safetensors');
  assert.equal(graph['3']?.inputs?.text, 'a lighthouse at dawn');
  assert.equal(graph['4']?.inputs?.text, 'blurry, extra fingers');
  assert.deepEqual(graph['5']?.inputs?.width, 832);
  assert.deepEqual(graph['5']?.inputs?.height, 1216);
  assert.deepEqual(graph['5']?.inputs?.batch_size, 1);
  assert.deepEqual(graph['6']?.inputs?.seed, 42);
  assert.deepEqual(graph['6']?.inputs?.steps, 34);
  assert.deepEqual(graph['6']?.inputs?.cfg, 6.5);
  assert.equal(graph['6']?.inputs?.sampler_name, 'dpmpp_2m');
  assert.equal(graph['6']?.inputs?.scheduler, 'karras');
  assert.deepEqual(graph['6']?.inputs?.denoise, 0.85);
  assert.deepEqual(graph['7']?.inputs?.vae, ['2', 0]);
  assert.deepEqual(graph['8']?.inputs?.images, ['7', 0]);
  assert.equal(JSON.stringify(templateGraph(template)), before, 'building must not wear down the template');
  assert.equal(validateWorkflowGraph(template, graph).outputNode, '8');
});

test('asking for the built-in VAE removes the loader node and rewires the decode', () => {
  const template = defaultWorkflowTemplate();
  const prepared = buildWorkflowGraph(template, settingsWith({ vae: '' }), 'a red apple', 1);
  assert.equal(prepared.graph['2'], undefined, 'the vae loader node is gone');
  assert.deepEqual(prepared.graph['7']?.inputs?.vae, ['1', 0]);
  assert.equal(validateWorkflowGraph(template, prepared.graph).outputNode, '8');
});

test('a clip skip inserts one node and points both prompts through it', () => {
  const template = defaultWorkflowTemplate();
  const skipped = buildWorkflowGraph(template, settingsWith({ clipSkip: 2, vae: '' }), 'a quiet room', 3);
  assert.equal(skipped.graph['9']?.class_type, 'CLIPSetLastLayer');
  assert.deepEqual(skipped.graph['9']?.inputs?.clip, ['1', 1]);
  assert.deepEqual(skipped.graph['9']?.inputs?.stop_at_clip_layer, -2);
  assert.deepEqual(skipped.graph['3']?.inputs?.clip, ['9', 0]);
  assert.deepEqual(skipped.graph['4']?.inputs?.clip, ['9', 0]);
  assert.equal(validateWorkflowGraph(template, skipped.graph).outputNode, '8');

  const plain = buildWorkflowGraph(template, settingsWith({ clipSkip: 0, vae: '' }), 'a quiet room', 3);
  assert.equal(plain.graph['9'], undefined);
  assert.deepEqual(plain.graph['3']?.inputs?.clip, ['1', 1]);
  assert.deepEqual(plain.graph['4']?.inputs?.clip, ['1', 1]);
});

test('a graph that lost a node is refused before ComfyUI ever sees it', () => {
  const template = defaultWorkflowTemplate();
  const prepared = buildWorkflowGraph(template, settingsWith(), 'a red apple', 1);
  const broken: WorkflowGraph = { ...prepared.graph };
  delete broken['6'];
  assert.throws(
    () => validateWorkflowGraph(template, broken),
    /sampler/i,
  );
  const miswired: WorkflowGraph = structuredClone(prepared.graph);
  miswired['7'] = { class_type: 'VAEDecode', inputs: { samples: ['6', 0] } };
  assert.throws(() => validateWorkflowGraph(template, miswired), /vae/i);
});

test('only the bundled graphs may be named, and the default one is always there', () => {
  assert.equal(WORKFLOW_TEMPLATES.length >= 1, true);
  assert.equal(workflowTemplate(DEFAULT_TEMPLATE_ID)?.id, DEFAULT_TEMPLATE_ID);
  assert.equal(workflowTemplate('flux-txt2img'), undefined);
  for (const template of WORKFLOW_TEMPLATES) {
    assert.ok(templateGraph(template), `${template.id} ships a graph file`);
    assert.equal(template.file.endsWith('.json'), true);
  }
});

test('saving a workflow keeps what is valid and refuses what is not, naming each field', async (t) => {
  const context = await createTestApp();
  t.after(async () => {
    await destroyTestApp(context);
  });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const db = context.app.db;
  assert.deepEqual(getWorkflowProfile(db), DEFAULT_WORKFLOW_PROFILE, 'a fresh install uses the default');

  const saved = saveWorkflowProfile(
    db,
    {
      label: 'My SDXL',
      templateId: DEFAULT_TEMPLATE_ID,
      checkpoint: 'realvisxlV50_v50.safetensors',
      vae: '',
      width: 832,
      height: 1216,
      steps: 28,
      cfg: 5.5,
      samplerName: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 1,
      negativePrompt: 'blurry',
      clipSkip: 0,
      timeoutSeconds: 180,
    },
    admin.id,
    { resources: null, shape: null },
  );
  assert.deepEqual(saved.errors, []);
  assert.equal(saved.profile.width, 832);
  assert.deepEqual(getWorkflowProfile(db), saved.profile, 'the save is what the next read returns');
  assert.equal(saved.warnings.length, 1, 'an unread model list is declared, not hidden');
  assert.match(saved.warnings[0] ?? '', /could not be read/);
  assert.equal(effectiveWorkflowSettings(saved.profile, defaultWorkflowTemplate()).modelName, 'realvisxlV50_v50.safetensors');

  const refused = saveWorkflowProfile(
    db,
    {
      label: '',
      templateId: 'flux-txt2img',
      checkpoint: '../secrets.safetensors',
      vae: '',
      width: 1001,
      height: 1216,
      steps: 400,
      cfg: 'seven',
      denoise: 3,
      clipSkip: 0,
      timeoutSeconds: 120,
      samplerName: 'dpmpp_2m',
      scheduler: 'karras',
      negativePrompt: 'blurry',
      seedMax: 5,
    },
    admin.id,
    { resources: null, shape: null },
  );
  assert.equal(refused.profile.width, 832, 'a refused save leaves the working profile alone');
  const joined = refused.errors.join('\n');
  assert.match(joined, /"seedMax" is not a workflow setting/);
  assert.match(joined, /a workflow name is required/);
  assert.match(joined, /graph "flux-txt2img" is not bundled/);
  assert.match(joined, /the checkpoint name/);
  assert.match(joined, /width must be a multiple of 8/);
  assert.match(joined, /steps must be from 1 to 100/);
  assert.match(joined, /cfg must be a number/);
  assert.match(joined, /denoise must be from 0 to 1/);
});

test('a saved configuration is checked against what ComfyUI actually has', async (t) => {
  const context = await createTestApp();
  t.after(async () => {
    await destroyTestApp(context);
  });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const resources: ComfyResources = {
    checkpoints: ['realvisxlV50_v50.safetensors'],
    vaes: ['sdxl_vae_fp16fix.safetensors'],
    samplers: ['euler', 'dpmpp_2m'],
    schedulers: ['karras'],
    ranges: {},
    issues: [],
    fetchedAt: new Date().toISOString(),
  };
  const body = {
    label: 'My SDXL',
    templateId: DEFAULT_TEMPLATE_ID,
    checkpoint: 'deleted-model.safetensors',
    vae: 'missing_vae.safetensors',
    width: 1024,
    height: 1024,
    steps: 30,
    cfg: 7,
    samplerName: 'lcm',
    scheduler: 'simple',
    denoise: 1,
    negativePrompt: '',
    clipSkip: 0,
    timeoutSeconds: 120,
  };
  const refused = saveWorkflowProfile(context.app.db, body, admin.id, { resources, shape: null });
  const joined = refused.errors.join('\n');
  assert.match(joined, /ComfyUI does not have "deleted-model.safetensors"/);
  assert.match(joined, /does not have the VAE "missing_vae.safetensors"/);
  assert.match(joined, /does not offer the sampler "lcm"/);
  assert.match(joined, /does not offer the scheduler "simple"/);

  const flux: CheckpointShape = {
    name: 'flux1-dev.safetensors',
    family: 'flux',
    width: 1024,
    height: 1024,
    supported: false,
    source: 'filename',
    warnings: [],
  };
  const accepted = saveWorkflowProfile(
    context.app.db,
    { ...body, checkpoint: 'realvisxlV50_v50.safetensors', vae: '', samplerName: 'dpmpp_2m', scheduler: 'karras' },
    admin.id,
    { resources, shape: flux },
  );
  assert.deepEqual(accepted.errors, []);
  assert.equal(accepted.warnings.some((warning) => /Flux/.test(warning)), true);

  const sd15 = saveWorkflowProfile(
    context.app.db,
    { ...body, checkpoint: 'realvisxlV50_v50.safetensors', vae: '', samplerName: 'dpmpp_2m', scheduler: 'karras', clipSkip: 8 },
    admin.id,
    {
      resources,
      shape: { ...flux, family: 'sdxl', supported: true, source: 'metadata', warnings: [] },
    },
  );
  assert.equal(sd15.warnings.some((warning) => /clip skip of 0 to 2/.test(warning)), true);
});

test("a user's overrides are checked against the bounds the panel was built from", () => {
  const settings = settingsWith();
  const options = workflowOptions(
    settings,
    {
      checkpoints: ['RealVisXL_V5.0_fp16.safetensors'],
      vaes: [],
      samplers: ['euler_a', 'dpmpp_2m'],
      schedulers: ['karras', 'normal'],
      ranges: {},
      issues: [],
      fetchedAt: new Date().toISOString(),
    },
    {
      name: 'RealVisXL_V5.0_fp16.safetensors',
      family: 'sdxl',
      width: 1024,
      height: 1024,
      supported: true,
      source: 'metadata',
      warnings: [],
    },
  );
  const merged = applyWorkflowOverrides(settings, { width: 832, steps: 24, samplerName: 'euler_a', negativePrompt: 'no text' }, options);
  assert.deepEqual(merged.errors, []);
  assert.equal(merged.settings.width, 832);
  assert.equal(merged.settings.height, 1024, 'untouched values stay as the admin set them');
  assert.equal(merged.settings.steps, 24);
  assert.equal(merged.settings.samplerName, 'euler_a');
  assert.equal(merged.settings.negativePrompt, 'no text');
  assert.equal(merged.settings.modelName, settings.modelName, 'a user may not change the model');

  const rejected = applyWorkflowOverrides(
    settings,
    { width: 1001, height: 4096, steps: 2.5, cfg: 90, denoise: 'all', samplerName: 'lcm', modelName: 'other.safetensors', negativePrompt: 'x'.repeat(2001) },
    options,
  );
  const joined = rejected.errors.join('\n');
  assert.equal(rejected.settings.width, settings.width, 'a rejected request changes nothing');
  assert.match(joined, /"modelName" cannot be changed for this generation/);
  assert.match(joined, /width must be a multiple of 8/);
  assert.match(joined, /height must be from 64 to 2048/);
  assert.match(joined, /steps must be a whole number/);
  assert.match(joined, /cfg must be from 0 to 20/);
  assert.match(joined, /denoise must be a number/);
  assert.match(joined, /samplerName "lcm" is not offered by this ComfyUI/);
  assert.match(joined, /negativePrompt must be 2000 characters or fewer/);

  const tooManyPixels = applyWorkflowOverrides(settings, { width: 2048, height: 2048 }, options);
  assert.match(tooManyPixels.errors.join('\n'), /more pixels than this model can take/);
  const nothing = applyWorkflowOverrides(settings, {}, options);
  assert.deepEqual(nothing.errors, []);
  assert.equal(nothing.settings.width, settings.width);
  assert.deepEqual(applyWorkflowOverrides(settings, 'nope', options).errors, ['overrides must be an object']);
});

test("the bounds meet this build's policy and what the server advertises", () => {
  const resources: ComfyResources = {
    checkpoints: [],
    vaes: [],
    samplers: [],
    schedulers: [],
    ranges: {
      steps: { min: 1, max: 60, step: 1 },
      cfg: { min: 1, max: 14, step: 0.5 },
      width: { min: 16, max: 4096, step: 8 },
      height: { min: 16, max: 4096, step: 8 },
    },
    issues: [],
    fetchedAt: new Date().toISOString(),
  };
  const sdxl = effectiveLimits('sdxl', resources);
  assert.deepEqual(sdxl.steps, { min: 1, max: 60 }, "the server's ceiling applies where it is lower");
  assert.deepEqual(sdxl.cfg, { min: 1, max: 14 });
  assert.deepEqual(sdxl.width, { min: 64, max: 2048 }, "this build's policy applies where it is lower");
  assert.equal(sdxl.maxPixels, 2_097_152);
  assert.equal(effectiveLimits('sd15', resources).maxPixels, 1_048_576);
  assert.deepEqual(effectiveLimits('sdxl', null), WORKFLOW_LIMITS);

  const contradicted = effectiveLimits('sdxl', {
    ...resources,
    ranges: { width: { min: 3000, max: 5000, step: 8 } },
  });
  assert.deepEqual(contradicted.width, WORKFLOW_LIMITS.width, 'an impossible advertised range is ignored');
});

test('resolution choices stay on multiples of eight and inside the bounds', () => {
  const limits = effectiveLimits('sdxl', null);
  const presets = resolutionPresets({ width: 1024, height: 1024 }, limits);
  assert.ok(presets.length >= 5);
  for (const preset of presets) {
    assert.equal(preset.width % 8, 0);
    assert.equal(preset.height % 8, 0);
    assert.ok(preset.width * preset.height <= limits.maxPixels);
    assert.ok(preset.label.length > 0);
  }
  assert.deepEqual(
    presets.find((preset) => preset.width === 1024 && preset.height === 1024)?.label,
    'Square',
  );
  const sd15 = resolutionPresets({ width: 512, height: 512 }, effectiveLimits('sd15', null));
  assert.ok(sd15.length >= 4);
  assert.deepEqual(
    sd15.find((preset) => preset.label === 'Square'),
    { label: 'Square', width: 512, height: 512 },
    "the square choice is the model's own size",
  );
  assert.ok(sd15.every((preset) => preset.width * preset.height <= 1_048_576));
  const tiny = resolutionPresets({ width: 1024, height: 1024 }, {
    ...limits,
    width: { min: 64, max: 256 },
    height: { min: 64, max: 256 },
  });
  assert.deepEqual(tiny, [], 'a preset that cannot fit is left out rather than offered and refused');
});

test('the playground panel still works when the model list could not be read', () => {
  const settings = settingsWith();
  const options = workflowOptions(settings, null, null, 'the ComfyUI did not answer');
  assert.equal(options.listAvailable, false);
  assert.equal(options.listDetail, 'the ComfyUI did not answer');
  assert.deepEqual(options.samplers, [settings.samplerName]);
  assert.deepEqual(options.schedulers, [settings.scheduler]);
  assert.equal(options.family, 'unknown');
  assert.deepEqual(options.native, { width: settings.width, height: settings.height });
  assert.equal(options.negativeDefault, DEFAULT_NEGATIVE_PROMPT);
  assert.ok(options.resolutions.length > 0);
});

test("ComfyUI's own node definitions become the lists the admin picks from", async (t) => {
  const comfy = await mockComfy({ classes: CLASSES });
  t.after(async () => {
    await comfy.close();
  });
  const resources = await fetchComfyResources(comfy.baseUrl);
  assert.deepEqual(resources.checkpoints, ['realvisxlV50_v50.safetensors', 'v1-5-pruned-emaonly.safetensors']);
  assert.deepEqual(resources.vaes, ['sdxl_vae_fp16fix.safetensors']);
  assert.deepEqual(resources.samplers, ['euler', 'euler_a', 'dpmpp_2m']);
  assert.deepEqual(resources.schedulers, ['normal', 'karras']);
  assert.deepEqual(resources.ranges.steps, { min: 1, max: 150, step: 1 });
  assert.deepEqual(resources.ranges.cfg, { min: 0, max: 30, step: 0.1 });
  assert.deepEqual(resources.ranges.width, { min: 16, max: 4096, step: 8 });
  assert.deepEqual(resources.issues, []);
  assert.equal(Number.isFinite(Date.parse(resources.fetchedAt)), true);
  assert.equal(peekResources(comfy.baseUrl), null, 'a direct read does not fill the cache');
});

test('an older ComfyUI that lists its ranges as bare numbers is still bounded', async (t) => {
  const comfy = await mockComfy({
    classes: {
      ...CLASSES,
      KSampler: {
        input: {
          required: {
            steps: [10, 60, { step: 1, default: 25 }],
            cfg: [1, 14],
            sampler_name: [['euler_a'], {}],
            scheduler: [['karras'], {}],
            denoise: [0, 1, { step: 0.01 }],
          },
        },
      },
    },
  });
  t.after(async () => {
    await comfy.close();
  });
  const resources = await fetchComfyResources(comfy.baseUrl);
  assert.deepEqual(resources.ranges.steps, { min: 10, max: 60, step: 1 });
  assert.deepEqual(resources.ranges.cfg, { min: 1, max: 14, step: 1 });
  assert.deepEqual(resources.ranges.denoise, { min: 0, max: 1, step: 0.01 });
  assert.deepEqual(effectiveLimits('sdxl', resources).steps, { min: 10, max: 60 });
});

test('a model list that is only partly there says what is missing', async (t) => {
  const comfy = await mockComfy({
    classes: { KSampler: CLASSES.KSampler },
    unknownClasses: ['VAELoader'],
  });
  t.after(async () => {
    await comfy.close();
  });
  const resources = await fetchComfyResources(comfy.baseUrl);
  assert.deepEqual(resources.samplers, ['euler', 'euler_a', 'dpmpp_2m']);
  assert.deepEqual(resources.checkpoints, []);
  assert.deepEqual(resources.vaes, []);
  const issues = resources.issues.join('\n');
  assert.match(issues, /\/object_info\/CheckpointLoaderSimple answered HTTP 404/);
  assert.match(issues, /VAELoader definition/);
  assert.match(issues, /EmptyLatentImage/);
});

test('a ComfyUI that answers nothing at all is an error, not an empty list', async (t) => {
  const comfy = await mockComfy({});
  t.after(async () => {
    await comfy.close();
  });
  await assert.rejects(
    () => fetchComfyResources(comfy.baseUrl),
    (error: unknown) => error instanceof ComfyDiscoveryError && /object_info/.test(error.message),
  );
  await assert.rejects(() => fetchComfyResources('  '), ComfyDiscoveryError);
});

test("a checkpoint's own metadata decides its shape, and its name is the fallback", async (t) => {
  const tagged = await mockComfy({
    metadata: {
      'modelspec.architecture': 'sdxl-v1-base',
      'modelspec.title': 'RealVisXL V5.0',
      'modelspec.resolution': '1024x1024',
    },
  });
  const untagged = await mockComfy({ metadata: null });
  t.after(async () => {
    await tagged.close();
    await untagged.close();
  });

  const fromMetadata = await inspectCheckpoint(tagged.baseUrl, 'realvisxlV50_v50.safetensors');
  assert.equal(fromMetadata.family, 'sdxl');
  assert.equal(fromMetadata.source, 'metadata');
  assert.equal(fromMetadata.supported, true);
  assert.deepEqual({ width: fromMetadata.width, height: fromMetadata.height }, { width: 1024, height: 1024 });
  assert.equal(fromMetadata.title, 'RealVisXL V5.0');
  assert.deepEqual(fromMetadata.warnings, []);

  const flux = await inspectCheckpoint(untagged.baseUrl, 'flux1-dev.safetensors');
  assert.equal(flux.family, 'flux');
  assert.equal(flux.supported, false);
  assert.equal(flux.source, 'filename');
  assert.match(flux.warnings.join(' '), /graph this build does not ship/);

  const fromName = await inspectCheckpoint(untagged.baseUrl, 'v1-5-pruned-emaonly.safetensors');
  assert.equal(fromName.family, 'sd15');
  assert.equal(fromName.source, 'filename');
  assert.deepEqual({ width: fromName.width, height: fromName.height }, { width: 512, height: 512 });

  const mystery = await inspectCheckpoint(untagged.baseUrl, 'mystery_thing.safetensors');
  assert.equal(mystery.family, 'unknown');
  assert.equal(mystery.source, 'none');
  assert.equal(mystery.supported, false);

  const nothing = await inspectCheckpoint(untagged.baseUrl, '   ');
  assert.equal(nothing.source, 'none');
  assert.match(nothing.warnings.join(' '), /no checkpoint is selected/);

  const unreadable = await inspectCheckpoint(
    untagged.baseUrl,
    'realvisxlV50_v50.safetensors',
    async () => {
      throw new TypeError('socket hang up');
    },
  );
  assert.equal(unreadable.source, 'filename');
  assert.match(unreadable.warnings.join(' '), /could not be read/);
});

test('a recommendation never names a sampler this ComfyUI does not have', () => {
  const shape: CheckpointShape = {
    name: 'realvisxlV50_v50.safetensors',
    family: 'sdxl',
    width: 1024,
    height: 1024,
    supported: true,
    source: 'metadata',
    warnings: [],
  };
  const offered: ComfyResources = {
    checkpoints: [],
    vaes: [],
    samplers: ['euler_a', 'ddim'],
    schedulers: ['normal'],
    ranges: {},
    issues: [],
    fetchedAt: new Date().toISOString(),
  };
  const recommended = recommendFor(shape, offered);
  assert.equal(recommended.samplerName, 'euler_a');
  assert.equal(recommended.scheduler, 'normal');
  assert.deepEqual(recommended.warnings, []);
  assert.equal(recommended.width, 1024);
  assert.equal(recommended.negativePrompt, DEFAULT_NEGATIVE_PROMPT);

  const starved = recommendFor(shape, { ...offered, samplers: ['lcm'], schedulers: ['sgm_uniform'] });
  assert.equal(starved.samplerName, 'lcm');
  assert.match(starved.warnings.join(' '), /does not offer a sampler this family prefers/);

  const blind = recommendFor({ ...shape, family: 'sd15', width: 512, height: 512 }, null);
  assert.equal(blind.samplerName, 'euler_a');
  assert.equal(blind.scheduler, 'normal');
  assert.equal(blind.width, 512);
  assert.equal(blind.clipSkip, 2);
  assert.equal(modelFamilyLabel('sd15'), 'SD 1.5');
});

test("a generation failure arrives in ComfyUI's own words", async (t) => {
  const refused = await mockComfy({
    reject: {
      status: 400,
      body: {
        error: { type: 'prompt_outputs_failed_validation', message: 'Prompt has no outputs' },
        node_errors: {
          '1': {
            class_type: 'CheckpointLoaderSimple',
            errors: [
              {
                type: 'value_not_in_list',
                message: 'Value not in list',
                details: "ckpt_name: 'RealVisXL_V5.0_fp16.safetensors' not in ['realvisxlV50_v50.safetensors']",
              },
            ],
          },
        },
      },
    },
  });
  const broken = await mockComfy({
    history: {
      'job-1': {
        status: {
          status_str: 'error',
          messages: [
            [
              'execution_error',
              { node_id: 6, node_type: 'KSampler', exception_message: 'CUDA out of memory' },
            ],
          ],
        },
        outputs: {},
      },
    },
  });
  const empty = await mockComfy({ file: false });
  t.after(async () => {
    await refused.close();
    await broken.close();
    await empty.close();
  });

  const rejection = await generateImage({
    baseUrl: refused.baseUrl,
    template: defaultWorkflowTemplate(),
    settings: settingsWith(),
    prompt: 'a red apple',
    seed: 5,
  }).catch((error: unknown) => error);
  assert.ok(rejection instanceof ImageGenerationError);
  assert.equal((rejection as ImageGenerationError).modelMissing, true);
  assert.match((rejection as Error).message, /Value not in list/);
  assert.match((rejection as Error).message, /node 1 \(CheckpointLoaderSimple\)/);

  const execution = await generateImage({
    baseUrl: broken.baseUrl,
    template: defaultWorkflowTemplate(),
    settings: settingsWith(),
    prompt: 'a red apple',
    seed: 5,
  }).catch((error: unknown) => error);
  assert.ok(execution instanceof ImageGenerationError);
  assert.match((execution as Error).message, /CUDA out of memory/);
  assert.equal((execution as ImageGenerationError).timedOut, false);

  await assert.rejects(
    () =>
      generateImage({
        baseUrl: empty.baseUrl,
        template: defaultWorkflowTemplate(),
        settings: settingsWith(),
        prompt: 'a red apple',
        seed: 5,
      }),
    ImageGenerationError,
  );

  const ok = await mockComfy({});
  t.after(async () => {
    await ok.close();
  });
  const generated = await generateImage({
    baseUrl: ok.baseUrl,
    template: defaultWorkflowTemplate(),
    settings: settingsWith({ width: 832, height: 1216, clipSkip: 2, vae: '' }),
    prompt: 'a red apple',
    seed: 9,
  });
  assert.equal(generated.seed, 9);
  assert.equal(generated.bytes.length > 0, true, 'the bytes are the image itself');
  assert.equal(generated.prompt, 'a red apple');
  assert.equal(ok.prompts.length, 1);
  const graph = (ok.prompts[0] as { prompt: WorkflowGraph }).prompt;
  assert.equal(graph['9']?.class_type, 'CLIPSetLastLayer');
  assert.equal(graph['2'], undefined);
  assert.deepEqual(graph['5']?.inputs?.width, 832);

  // A graph this build cannot assemble is a configuration problem, and must not arrive as
  // a network complaint about a service that was never asked anything.
  const template = defaultWorkflowTemplate();
  const mangled = { ...template, nodes: { ...template.nodes, sampler: '42' } };
  const brokenGraph = await generateImage({
    baseUrl: ok.baseUrl,
    template: mangled,
    settings: settingsWith(),
    prompt: 'a red apple',
    seed: 5,
  }).catch((error: unknown) => error);
  assert.ok(brokenGraph instanceof ImageWorkflowError, 'the graph problem keeps its own type');
  assert.doesNotMatch((brokenGraph as Error).message, /could not be reached/);
});

test('a missing checkpoint is reported before a generation is attempted', () => {
  const resources: ComfyResources = {
    checkpoints: ['realvisxlV50_v50.safetensors'],
    vaes: [],
    samplers: [],
    schedulers: [],
    ranges: {},
    issues: [],
    fetchedAt: new Date().toISOString(),
  };
  assert.equal(missingCheckpointProblem(resources, 'realvisxlV50_v50.safetensors'), undefined);
  assert.match(missingCheckpointProblem(resources, 'gone.safetensors') ?? '', /no longer in ComfyUI's model list/);
  assert.equal(missingCheckpointProblem(null, 'gone.safetensors'), undefined, 'an unread list is not a verdict');
  assert.equal(
    missingCheckpointProblem({ ...resources, checkpoints: [] }, 'gone.safetensors'),
    undefined,
  );
});

test('the admin routes keep the editor honest end to end', async (t) => {
  const comfy = await mockComfy({ classes: CLASSES, metadata: null });
  const context = await createTestApp({ image: { enabled: false, comfyUrl: '' } });
  t.after(async () => {
    await destroyTestApp(context);
    await comfy.close();
  });
  const admin = await makeUser(context, 'root', { role: 'admin' });
  const alice = await makeUser(context, 'alice');
  const adminSession = await login(context, admin.username);
  const memberSession = await login(context, alice.username);

  const configured = await request(context, '/api/admin/image-playground', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { enabled: true, comfyUrl: comfy.baseUrl, galleryMax: 24 },
  });
  assert.equal(configured.status, 200);

  const refreshed = await request(context, '/api/admin/image-playground/resources', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { refresh: true },
  });
  assert.equal(refreshed.status, 200);
  const withModels = refreshed.body as ImagePlaygroundAdminPayload;
  assert.equal(withModels.resourcesStatus.ok, true);
  assert.deepEqual(withModels.resources?.samplers, ['euler', 'euler_a', 'dpmpp_2m']);
  assert.equal(withModels.templates.length, WORKFLOW_TEMPLATES.length);
  assert.ok(withModels.options.resolutions.length > 0);

  const refused = await request(context, '/api/admin/image-playground/workflow', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { ...withModels.profile, checkpoint: 'realvisxlV50_v50.safetensors', width: 1001 },
  });
  assert.equal(refused.status, 400);
  const refusedText = String((refused.body as { error?: string }).error ?? '');
  assert.match(refusedText, /width must be a multiple of 8/);
  assert.match(refusedText, /"id" is not a workflow setting/, 'a stray field is named, not ignored');

  const inspected = await request(context, '/api/admin/image-playground/inspect', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { checkpoint: 'realvisxlV50_v50.safetensors' },
  });
  assert.equal(inspected.status, 200);
  const realvis = inspected.body as {
    shape: CheckpointShape;
    recommended: { samplerName: string; scheduler: string };
    limits: { maxPixels: number };
    resolutions: unknown[];
    suggestedLabel: string;
  };
  assert.equal(realvis.shape.family, 'sdxl');
  assert.equal(realvis.shape.supported, true);
  assert.equal(realvis.shape.source, 'filename', 'an untagged file says so rather than pretending');
  assert.equal(realvis.recommended.samplerName, 'dpmpp_2m');
  assert.equal(realvis.limits.maxPixels, 2_097_152);
  assert.ok(realvis.resolutions.length > 0);
  assert.equal(realvis.suggestedLabel, 'realvisxlV50 v50');

  const saved = await request(context, '/api/admin/image-playground/workflow', {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: {
      label: 'RealVis on this box',
      templateId: DEFAULT_TEMPLATE_ID,
      checkpoint: 'realvisxlV50_v50.safetensors',
      vae: 'sdxl_vae_fp16fix.safetensors',
      width: 832,
      height: 1216,
      steps: 28,
      cfg: 5.5,
      samplerName: 'euler_a',
      scheduler: 'karras',
      denoise: 1,
      negativePrompt: 'blurry',
      clipSkip: 0,
      timeoutSeconds: 180,
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const payload = saved.body as ImagePlaygroundAdminPayload & { warnings: string[] };
  assert.deepEqual(payload.warnings, []);
  assert.equal(payload.workflow.width, 832);
  assert.equal(payload.generationAvailable, true);

  const page = await request(context, '/api/image-playground', { cookie: memberSession.cookie });
  const bootstrap = page.body as ImagePlaygroundBootstrap;
  assert.equal(page.status, 200);
  assert.deepEqual(bootstrap.options.samplers, ['euler', 'euler_a', 'dpmpp_2m']);
  assert.equal(bootstrap.options.family, 'sdxl');
  assert.equal(bootstrap.workflow.width, 832);
  assert.ok(bootstrap.options.resolutions.length > 0);

  const generated = await request(context, '/api/image-playground/generate', {
    method: 'POST',
    cookie: memberSession.cookie,
    body: { prompt: 'a red apple', seed: 11, overrides: { width: 1152, height: 896, steps: 20 } },
  });
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  const result = generated.body as {
    image: { seed: number; modelName: string; workflowLabel: string };
    settings: ImageWorkflowSettings;
  };
  assert.deepEqual({ seed: result.image.seed, model: result.image.modelName }, { seed: 11, model: 'realvisxlV50_v50.safetensors' });
  assert.equal(result.image.workflowLabel, 'RealVis on this box');
  assert.equal(result.settings.width, 1152);
  assert.equal(result.settings.steps, 20);
  assert.equal(result.settings.modelName, 'realvisxlV50_v50.safetensors');

  const refusedOverride = await request(context, '/api/image-playground/generate', {
    method: 'POST',
    cookie: memberSession.cookie,
    body: { prompt: 'a red apple', overrides: { checkpoint: 'someone-elses.safetensors' } },
  });
  assert.equal(refusedOverride.status, 400);
  assert.match(String((refusedOverride.body as { error?: string }).error ?? ''), /cannot be changed for this generation/);

  const fluxRead = await request(context, '/api/admin/image-playground/inspect', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { checkpoint: 'flux1-dev.safetensors' },
  });
  const flux = fluxRead.body as {
    shape: CheckpointShape;
    recommended: { samplerName: string };
    limits: { maxPixels: number };
    resolutions: unknown[];
    suggestedLabel: string;
  };
  assert.equal(fluxRead.status, 200);
  assert.equal(flux.shape.family, 'flux');
  assert.equal(flux.shape.supported, false);
  assert.ok(flux.resolutions.length > 0);
  assert.equal(flux.suggestedLabel, 'flux1 dev');

  const unreadShape = await request(context, '/api/admin/image-playground/inspect', {
    method: 'POST',
    cookie: adminSession.cookie,
    body: { checkpoint: '../escape.safetensors' },
  });
  assert.equal(unreadShape.status, 400);
  assert.match(String((unreadShape.body as { error?: string }).error ?? ''), /the checkpoint name/);

  const memberRead = await request(context, '/api/admin/image-playground', { cookie: memberSession.cookie });
  assert.equal(memberRead.status, 403);
  assert.equal(suggestLabel('RealVisXL_V5.0_fp16.safetensors'), 'RealVisXL V5.0 fp16');
});

test('the checkpoint list opens wide and narrows only on typed text', () => {
  const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
  // The name sitting in the box marks the entry in use; it must not filter the list, or an
  // administrator opening the dropdown sees one model and concludes the rest are missing.
  assert.match(client, /const query = wfCheckpointQuery\.trim\(\)\.toLowerCase\(\);/);
  assert.doesNotMatch(client, /const query = typed\.toLowerCase\(\);/);
  assert.match(client, /addEventListener\('focus', openCheckpointList\)/);
  assert.match(client, /addEventListener\('click', openCheckpointList\)/);
  assert.match(client, /wfCheckpointQuery = adminImageCheckpoint\.value;/);
  assert.match(client, /function openCheckpointList\(\): void \{\n\s*wfCheckpointQuery = '';/);
  assert.match(client, /function closeCheckpointList\(\): void \{\n\s*wfCheckpointQuery = '';/);
  // Escape closes the open list and stops there; the same keypress must not close the admin
  // modal behind it and strand the administrator outside a form they were still filling in.
  assert.match(client, /const listWasOpen = !adminImageCheckpointMenu\.hidden;/);
  assert.match(client, /if \(listWasOpen\) \{\n\s*event\.preventDefault\(\);\n\s*event\.stopPropagation\(\);/);
});
