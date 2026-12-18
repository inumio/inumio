import {
  agentHandleFromName,
  parseAgentAliases,
  validateAgentIdentity,
  type AiSetupAgent,
  type AiSetupConnectionCheck,
  type AiSetupFinishResult,
  type AiSetupSnapshot,
  type AiSetupTestResult,
} from '../shared/ai-agent.js';
import { AI_BOT_DISPLAY_NAME } from '../shared/ai.js';
import { IANA_TIMEZONES, isValidTimezone } from '../shared/timezone.js';

type View = 'loading' | 'wizard' | 'access' | 'offline' | 'success';
type BusyKind = 'connection' | 'step' | 'test-agent' | 'test-vision' | 'finish';

interface AdminModelState {
  models: string[];
  engineModel: string;
  configuredModel: string;
  effectiveModel: string;
  selection: string;
  source: 'selection' | 'default';
  reachable: boolean;
  detail: string;
}

interface ApiErrorBody {
  error?: unknown;
  code?: unknown;
  fields?: unknown;
}

class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fields: Record<string, string> | undefined;
  constructor(status: number, message: string, code?: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

interface SavedConfig {
  baseUrl: string;
  modelSelection: string;
  agentName: string;
  aliases: string;
  visionEnabled: boolean;
  visionMaxImages: number;
  timezone: string;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`AI setup page is missing #${id}`);
  return element as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const loadingView = byId<HTMLElement>('wizard-loading');
const accessView = byId<HTMLElement>('wizard-access');
const offlineView = byId<HTMLElement>('wizard-offline');
const successView = byId<HTMLElement>('wizard-success');
const form = byId<HTMLFormElement>('wizard-form');

const alertBox = byId<HTMLElement>('wizard-alert');
const backButton = byId<HTMLButtonElement>('wizard-back');
const nextButton = byId<HTMLButtonElement>('wizard-next');
const nextLabel = byId<HTMLElement>('wizard-next-label');
const submitHelp = byId<HTMLElement>('wizard-submit-help');
const retryButton = byId<HTMLButtonElement>('wizard-retry');

const baseUrlInput = byId<HTMLInputElement>('ai-engine-url');
const apiKeyInput = byId<HTMLInputElement>('ai-engine-key');
const connectionTestButton = byId<HTMLButtonElement>('ai-connection-test');
const connectionStatus = byId<HTMLElement>('ai-connection-status');
const connectionResult = byId<HTMLElement>('ai-connection-result');

const modelSelect = byId<HTMLSelectElement>('ai-model-select');
const agentNameInput = byId<HTMLInputElement>('ai-agent-name');
const aliasesInput = byId<HTMLInputElement>('ai-agent-aliases');
const agentPreviewAvatar = byId<HTMLElement>('ai-agent-preview-avatar');
const agentPreviewName = byId<HTMLElement>('ai-agent-preview-name');
const agentPreviewHandle = byId<HTMLElement>('ai-agent-preview-handle');
const agentPreviewNames = byId<HTMLElement>('ai-agent-preview-names');

const visionInput = byId<HTMLInputElement>('ai-vision-enabled');
const visionMaxSelect = byId<HTMLSelectElement>('ai-vision-max');
const timezoneSelect = byId<HTMLSelectElement>('ai-timezone-select');

const agentTestButton = byId<HTMLButtonElement>('ai-test-agent');
const visionTestButton = byId<HTMLButtonElement>('ai-test-vision');
const agentTestResult = byId<HTMLElement>('ai-test-agent-result');
const visionTestResult = byId<HTMLElement>('ai-test-vision-result');

const successCopy = byId<HTMLElement>('wizard-success-copy');
const successEngine = byId<HTMLElement>('wizard-success-engine');
const successModel = byId<HTMLElement>('wizard-success-model');
const successAgent = byId<HTMLElement>('wizard-success-agent');
const successVision = byId<HTMLElement>('wizard-success-vision');
const successMention = byId<HTMLElement>('wizard-success-mention');

const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-wizard-panel]'));
const stepIndicators = Array.from(
  document.querySelectorAll<HTMLElement>('[data-wizard-step-indicator]'),
);
const mobileBars = Array.from(document.querySelectorAll<HTMLElement>('[data-wizard-bar]'));
const mobileStep = byId<HTMLElement>('wizard-mobile-step');

const fieldErrorElements = Array.from(
  document.querySelectorAll<HTMLElement>('[data-wizard-error-for]'),
);
const fieldErrors = new Map<string, HTMLElement>();
for (const element of fieldErrorElements) {
  const key = element.dataset.wizardErrorFor;
  if (key) fieldErrors.set(key, element);
}

const inputByError = new Map<string, HTMLInputElement | HTMLSelectElement>([
  ['engine.baseUrl', baseUrlInput],
  ['engine.apiKey', apiKeyInput],
  ['model.selection', modelSelect],
  ['agent.displayName', agentNameInput],
  ['agent.aliases', aliasesInput],
  ['vision.enabled', visionInput],
  ['vision.maxImages', visionMaxSelect],
  ['vision.timezone', timezoneSelect],
]);
const inputOrder: Array<[string, HTMLInputElement | HTMLSelectElement]> = [
  ['engine.baseUrl', baseUrlInput],
  ['engine.apiKey', apiKeyInput],
  ['model.selection', modelSelect],
  ['agent.displayName', agentNameInput],
  ['agent.aliases', aliasesInput],
  ['vision.enabled', visionInput],
  ['vision.maxImages', visionMaxSelect],
  ['vision.timezone', timezoneSelect],
];

const BAD_KEY_SHAPE = /[\s\u0000-\u001f\u007f]/;

const state: {
  step: number;
  snapshot?: AiSetupSnapshot;
  connection?: AiSetupConnectionCheck;
  connectionSignature?: string;
  modelsLoaded: boolean;
  models: string[];
  engineModel: string;
  modelSelection: string;
  agentTest?: AiSetupTestResult;
  visionTest?: AiSetupTestResult;
  saved: SavedConfig;
  completed: boolean;
} = {
  step: 1,
  modelsLoaded: false,
  models: [],
  engineModel: '',
  modelSelection: '',
  saved: {
    baseUrl: '',
    modelSelection: '',
    agentName: '',
    aliases: '',
    visionEnabled: false,
    visionMaxImages: 4,
    timezone: '',
  },
  completed: false,
};

let busy = false;
let busyKind: BusyKind | undefined;

function focusHeading(root: HTMLElement): void {
  const heading = root.querySelector<HTMLElement>('h1');
  if (!heading) return;
  heading.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function setView(view: View): void {
  loadingView.hidden = view !== 'loading';
  form.hidden = view !== 'wizard';
  accessView.hidden = view !== 'access';
  offlineView.hidden = view !== 'offline';
  successView.hidden = view !== 'success';
}

function showAlert(message: string): void {
  alertBox.textContent = message;
  alertBox.hidden = message.length === 0;
}

function clearFieldErrors(): void {
  for (const element of fieldErrorElements) {
    element.textContent = '';
    element.hidden = true;
  }
  for (const input of inputByError.values()) input.removeAttribute('aria-invalid');
  alertBox.textContent = '';
  alertBox.hidden = true;
}

function clearFieldError(key: string): void {
  const element = fieldErrors.get(key);
  if (element) {
    element.textContent = '';
    element.hidden = true;
  }
  inputByError.get(key)?.removeAttribute('aria-invalid');
  const anyVisible = fieldErrorElements.some((entry) => !entry.hidden);
  if (!anyVisible) {
    alertBox.hidden = true;
    alertBox.textContent = '';
  }
}

function errorStep(key: string): number {
  if (key.startsWith('engine.')) return 1;
  if (key.startsWith('model.')) return 2;
  if (key.startsWith('agent.')) return 3;
  if (key.startsWith('vision.')) return 4;
  return 0;
}

function showErrors(
  errors: Record<string, string | undefined>,
  targetStep = state.step,
): void {
  clearFieldErrors();
  const general: string[] = [];
  for (const [key, message] of Object.entries(errors)) {
    if (!message) continue;
    const step = errorStep(key);
    if (step !== 0 && step !== targetStep) {
      general.push(message);
      continue;
    }
    const errorElement = fieldErrors.get(key);
    if (errorElement) {
      errorElement.textContent = message;
      errorElement.hidden = false;
      inputByError.get(key)?.setAttribute('aria-invalid', 'true');
    } else {
      general.push(message);
    }
  }
  showAlert(
    general.length > 0 ? [...new Set(general)].join(' ') : 'Check the highlighted fields and try again.',
  );
  const firstInvalid = inputOrder.find(
    ([key]) => fieldErrors.get(key)?.hidden === false,
  );
  firstInvalid?.[1].focus();
}

function showAccess(): void {
  setView('access');
  window.setTimeout(() => focusHeading(accessView), 0);
}

function showOffline(): void {
  setView('offline');
  window.setTimeout(() => focusHeading(offlineView), 0);
}

function setBusy(value: boolean, kind?: BusyKind): void {
  busy = value;
  busyKind = value ? kind : undefined;
  updateStepChrome();
}

async function withBusy(kind: BusyKind, task: () => Promise<void>): Promise<void> {
  if (busy) return;
  setBusy(true, kind);
  try {
    await task();
  } catch (error) {
    handleApiFailure(error, 'Something went wrong. Try again.');
  } finally {
    setBusy(false);
  }
}

async function api<T>(route: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(route, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    credentials: 'same-origin',
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const body =
      payload && typeof payload === 'object' ? (payload as ApiErrorBody) : ({} as ApiErrorBody);
    const message =
      typeof body.error === 'string' ? body.error : `The request failed (${response.status}).`;
    const code = typeof body.code === 'string' ? body.code : undefined;
    let fields: Record<string, string> | undefined;
    if (body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)) {
      fields = {};
      for (const [key, value] of Object.entries(body.fields as Record<string, unknown>)) {
        if (typeof value === 'string') fields[key] = value;
      }
    }
    throw new ApiError(response.status, message, code, fields);
  }
  return payload as T;
}

function handleApiFailure(error: unknown, fallback: string): void {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      showAccess();
      return;
    }
    if (error.fields && Object.keys(error.fields).length > 0) {
      let target = 0;
      for (const key of Object.keys(error.fields)) {
        const step = errorStep(key);
        if (step > 0 && (target === 0 || step < target)) target = step;
      }
      if (target > 0 && target !== state.step) goToStep(target, false);
      showErrors(error.fields, target > 0 ? target : state.step);
      return;
    }
    showAlert(error.message || fallback);
    return;
  }
  showAlert('We couldn’t reach Inumio. Check the connection and try again.');
}

function signature(baseUrl: string, apiKey: string): string {
  return `${baseUrl.trim()}\n${apiKey.trim()}`;
}

function baseUrlProblem(value: string): string | undefined {
  if (!value) return 'Enter the engine base URL.';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return 'Use an http:// or https:// address.';
    }
    if (url.search || url.hash) return 'A base URL must not carry a query string or a fragment.';
    return undefined;
  } catch {
    return 'Enter a valid URL, including http:// or https://.';
  }
}

function updateKeyPlaceholder(source: 'env' | 'stored' | 'none'): void {
  apiKeyInput.placeholder =
    source === 'stored'
      ? 'Saved key is set — paste a new key to replace'
      : source === 'env'
        ? 'Environment key in use — type a key to override'
        : 'Paste the engine API key';
}

function buildVisionCount(maxImages: number): void {
  visionMaxSelect.replaceChildren();
  for (let index = 1; index <= 8; index += 1) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = String(index);
    visionMaxSelect.append(option);
  }
  if (maxImages > 8) {
    const current = document.createElement('option');
    current.value = String(maxImages);
    current.textContent = String(maxImages);
    visionMaxSelect.append(current);
  }
  visionMaxSelect.value = String(maxImages);
}

function buildTimezoneOptions(selected: string): void {
  timezoneSelect.replaceChildren();
  for (const zone of IANA_TIMEZONES) {
    const option = document.createElement('option');
    option.value = zone;
    option.textContent = zone;
    timezoneSelect.append(option);
  }
  if (selected && !IANA_TIMEZONES.includes(selected)) {
    const current = document.createElement('option');
    current.value = selected;
    current.textContent = selected;
    timezoneSelect.append(current);
  }
  timezoneSelect.value = selected;
}

function updateAgentPreview(): void {
  const name = agentNameInput.value.replace(/\s+/g, ' ').trim() || AI_BOT_DISPLAY_NAME;
  const handle = agentHandleFromName(name);
  const aliases = parseAgentAliases(aliasesInput.value).aliases;
  agentPreviewAvatar.textContent = (
    name.charAt(0) || AI_BOT_DISPLAY_NAME.charAt(0)
  ).toUpperCase();
  agentPreviewName.textContent = name;
  agentPreviewHandle.textContent = handle ? `@${handle}` : '@—';
  agentPreviewNames.textContent =
    aliases.length > 0
      ? `Also answers to ${aliases.map((alias) => `“${alias}”`).join(', ')}.`
      : 'Answers to its name.';
}

function clearTests(): void {
  state.agentTest = undefined;
  state.visionTest = undefined;
  agentTestResult.replaceChildren();
  agentTestResult.hidden = true;
  visionTestResult.replaceChildren();
  visionTestResult.hidden = true;
}

function populateModels(): void {
  const snapshot = state.snapshot;
  if (!snapshot) return;
  const models = state.models;
  const fallback = snapshot.engine.modelConfigured || state.engineModel;
  const selection = state.modelSelection || '__default__';
  modelSelect.replaceChildren();
  const defaultOption = document.createElement('option');
  defaultOption.value = '__default__';
  defaultOption.textContent = fallback ? `Engine default — ${fallback}` : 'Engine default';
  modelSelect.append(defaultOption);
  for (const id of models) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = id === state.engineModel ? `${id} (loaded)` : id;
    modelSelect.append(option);
  }
  if (selection !== '__default__' && !models.includes(selection)) {
    const stale = document.createElement('option');
    stale.value = selection;
    stale.textContent = `${selection} (not advertised)`;
    modelSelect.append(stale);
  }
  modelSelect.value = selection;
  if (modelSelect.value !== selection) modelSelect.value = '__default__';
}

async function ensureModels(): Promise<void> {
  if (state.modelsLoaded) {
    populateModels();
    return;
  }
  try {
    const models = await api<AdminModelState>('/api/admin/ai/models');
    state.models = models.models;
    state.engineModel = models.engineModel;
    state.modelsLoaded = true;
    if (!state.modelSelection) state.modelSelection = models.selection;
    populateModels();
  } catch (error) {
    handleApiFailure(error, 'could not list the engine models');
  }
}

function renderConnectionResult(result: AiSetupConnectionCheck): void {
  connectionResult.replaceChildren();
  const card = el('div', `ai-connect-card ${result.ok ? 'is-ok' : 'is-bad'}`);
  const icon = el('span', 'ai-connect-icon', result.ok ? '✓' : '!');
  const main = el('div', 'ai-connect-main');
  main.append(
    el('p', 'ai-connect-headline', result.ok ? 'Connection works' : 'Connection not ready'),
    el('p', 'ai-connect-detail', result.detail),
  );
  const facts = el('dl', 'ai-connect-facts');
  for (const [label, value] of [
    ['Engine', result.baseDetail],
    ['API key', result.keyDetail],
  ] as const) {
    if (!value) continue;
    const row = el('div');
    row.append(el('dt', undefined, label), el('dd', undefined, value));
    facts.append(row);
  }
  main.append(facts);
  card.append(icon, main);
  connectionResult.append(card);
  connectionResult.hidden = false;
}

async function runConnectionTest(): Promise<AiSetupConnectionCheck | undefined> {
  clearFieldErrors();
  const baseUrl = baseUrlInput.value.trim();
  const apiKey = apiKeyInput.value.trim();
  const errors: Record<string, string> = {};
  const problem = baseUrlProblem(baseUrl);
  if (problem) errors['engine.baseUrl'] = problem;
  if (apiKey && BAD_KEY_SHAPE.test(apiKey)) {
    errors['engine.apiKey'] = 'The API key cannot contain whitespace or control characters.';
  }
  if (Object.keys(errors).length > 0) {
    connectionResult.hidden = true;
    connectionStatus.textContent = '';
    connectionStatus.className = 'ai-connect-status';
    showErrors(errors);
    return undefined;
  }
  connectionStatus.className = 'ai-connect-status is-busy';
  connectionStatus.textContent = 'Testing the connection…';
  let result: AiSetupConnectionCheck;
  try {
    result = await api<AiSetupConnectionCheck>('/api/admin/ai/setup/connection', {
      method: 'POST',
      body: JSON.stringify({ baseUrl, apiKey }),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      showAccess();
      return undefined;
    }
    connectionStatus.className = 'ai-connect-status is-bad';
    connectionStatus.textContent =
      'We couldn’t test the connection. Check that Inumio is running and try again.';
    return undefined;
  }
  state.connection = result;
  state.connectionSignature = signature(baseUrl, apiKey);
  state.models = result.models;
  state.engineModel = result.engineModel;
  state.modelsLoaded = true;
  renderConnectionResult(result);
  connectionStatus.className = `ai-connect-status ${result.ok ? 'is-ok' : 'is-bad'}`;
  connectionStatus.textContent = result.ok ? 'Connection works.' : 'The connection is not ready.';
  return result;
}

function invalidateConnection(): void {
  if (!state.connection) return;
  state.connection = undefined;
  state.connectionSignature = undefined;
  connectionResult.hidden = true;
  connectionResult.replaceChildren();
  connectionStatus.className = 'ai-connect-status';
  connectionStatus.textContent = 'The connection changed. Test it again.';
}

function renderTestResult(target: HTMLElement, result: AiSetupTestResult): void {
  target.replaceChildren();
  target.hidden = false;
  if (result.ok) {
    const wrap = el('div', 'ai-test-outcome is-ok');
    wrap.append(
      el(
        'p',
        'ai-test-outcome-title',
        result.kind === 'vision' ? 'The engine accepted the image.' : 'The agent answered.',
      ),
    );
    if (result.reply) {
      const bubble = el('div', 'ai-test-bubble');
      bubble.append(
        el('span', 'ai-test-bubble-name', state.snapshot?.agent.displayName ?? AI_BOT_DISPLAY_NAME),
      );
      bubble.append(el('p', 'ai-test-bubble-text', result.reply));
      wrap.append(bubble);
    }
    const meta = [result.model ?? '', `${result.ms} ms`].filter(Boolean).join(' · ');
    wrap.append(el('p', 'ai-test-meta', meta));
    target.append(wrap);
    return;
  }
  const wrap = el('div', 'ai-test-outcome is-bad');
  wrap.append(
    el(
      'p',
      'ai-test-outcome-title',
      result.kind === 'vision' ? 'The image test did not pass.' : 'The message test did not pass.',
    ),
  );
  wrap.append(el('p', 'ai-test-outcome-detail', result.error ?? 'The engine did not answer.'));
  target.append(wrap);
}

async function runAgentTest(): Promise<void> {
  let result: AiSetupTestResult;
  try {
    result = await api<AiSetupTestResult>('/api/admin/ai/setup/test', {
      method: 'POST',
      body: JSON.stringify({ kind: 'agent' }),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      showAccess();
      return;
    }
    result = {
      kind: 'agent',
      ok: false,
      ms: 0,
      error:
        error instanceof ApiError
          ? error.message
          : 'We couldn’t reach Inumio. Check the connection and try again.',
    };
  }
  state.agentTest = result;
  renderTestResult(agentTestResult, result);
}

async function runVisionTest(): Promise<void> {
  let result: AiSetupTestResult;
  try {
    result = await api<AiSetupTestResult>('/api/admin/ai/setup/test', {
      method: 'POST',
      body: JSON.stringify({ kind: 'vision' }),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      showAccess();
      return;
    }
    result = {
      kind: 'vision',
      ok: false,
      ms: 0,
      error:
        error instanceof ApiError
          ? error.message
          : 'We couldn’t reach Inumio. Check the connection and try again.',
    };
  }
  state.visionTest = result;
  renderTestResult(visionTestResult, result);
}

function updateStepChrome(): void {
  for (const panel of panels) {
    panel.hidden = Number(panel.dataset.wizardPanel) !== state.step;
  }
  if (state.completed) {
    for (const indicator of stepIndicators) {
      indicator.classList.add('is-complete');
      indicator.classList.remove('is-current');
      indicator.removeAttribute('aria-current');
      const dot = indicator.querySelector<HTMLElement>('.setup-step-dot');
      if (dot) dot.textContent = '✓';
    }
    for (const bar of mobileBars) {
      bar.classList.add('is-done');
      bar.classList.remove('is-current');
    }
    mobileStep.textContent = 'Complete';
  } else {
    for (const indicator of stepIndicators) {
      const index = Number(indicator.dataset.wizardStepIndicator);
      const dot = indicator.querySelector<HTMLElement>('.setup-step-dot');
      indicator.classList.toggle('is-complete', index < state.step);
      indicator.classList.toggle('is-current', index === state.step);
      if (index === state.step) indicator.setAttribute('aria-current', 'step');
      else indicator.removeAttribute('aria-current');
      if (dot) dot.textContent = index < state.step ? '✓' : String(index);
    }
    for (const bar of mobileBars) {
      const index = Number(bar.dataset.wizardBar);
      bar.classList.toggle('is-done', index < state.step);
      bar.classList.toggle('is-current', index === state.step);
    }
    mobileStep.textContent = `Step ${state.step} of 5`;
  }
  backButton.hidden = state.step === 1 || busy;
  nextButton.disabled =
    busy || (state.step === 5 && state.agentTest?.ok !== true);
  nextLabel.textContent = busy
    ? busyKind === 'finish'
      ? 'Finishing…'
      : 'Working…'
    : state.step === 5
      ? 'Finish setup'
      : 'Continue';
  connectionTestButton.disabled = busy;
  connectionTestButton.textContent = busyKind === 'connection' ? 'Testing…' : 'Test connection';
  agentTestButton.disabled = busy;
  agentTestButton.textContent = busyKind === 'test-agent' ? 'Sending…' : 'Send test message';
  visionTestButton.disabled = busy;
  visionTestButton.textContent = busyKind === 'test-vision' ? 'Sending…' : 'Send test image';
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
  if (state.step === 5) {
    submitHelp.textContent =
      state.agentTest?.ok === true
        ? 'Message test passed. Finishing turns the agent on.'
        : 'Send the message test to enable Finish setup.';
  } else if (state.step === 1) {
    submitHelp.textContent = 'Test the connection, then continue to pick a model.';
  } else if (state.step === 2) {
    submitHelp.textContent = 'The model applies to the next reply.';
  } else if (state.step === 3) {
    submitHelp.textContent = 'The name and aliases can be changed later in Admin → AI.';
  } else {
    submitHelp.textContent = 'Vision is required to finish this AI agent setup. The timezone comes from first-run setup.';
  }
}

function goToStep(nextStep: number, focus = true): void {
  state.step = nextStep;
  clearFieldErrors();
  updateStepChrome();
  if (nextStep === 2) {
    populateModels();
    void ensureModels();
  }
  if (nextStep === 3) updateAgentPreview();
  if (focus) {
    const panel = panels.find((entry) => Number(entry.dataset.wizardPanel) === nextStep);
    if (panel) window.setTimeout(() => focusHeading(panel), 0);
  }
}

function applySnapshot(snapshot: AiSetupSnapshot): void {
  state.snapshot = snapshot;
  state.connection = undefined;
  state.connectionSignature = undefined;
  state.modelsLoaded = false;
  state.models = [];
  state.engineModel = '';
  state.modelSelection = snapshot.engine.modelSelection;
  state.agentTest = undefined;
  state.visionTest = undefined;
  state.completed = false;
  state.saved = {
    baseUrl: snapshot.engine.baseUrl,
    modelSelection: snapshot.engine.modelSelection,
    agentName: snapshot.agent.displayName,
    aliases: parseAgentAliases(snapshot.agent.aliases).aliases.join(', '),
    visionEnabled: snapshot.engine.visionEnabled,
    visionMaxImages: snapshot.engine.visionMaxImages,
    timezone: snapshot.timezone,
  };
  baseUrlInput.value = snapshot.engine.baseUrl;
  apiKeyInput.value = '';
  updateKeyPlaceholder(snapshot.engine.apiKeySource);
  agentNameInput.value = snapshot.agent.displayName;
  aliasesInput.value = snapshot.agent.aliases;
  visionInput.checked = snapshot.engine.visionEnabled;
  buildVisionCount(snapshot.engine.visionMaxImages);
  buildTimezoneOptions(snapshot.timezone);
  connectionResult.replaceChildren();
  connectionResult.hidden = true;
  connectionStatus.textContent = '';
  connectionStatus.className = 'ai-connect-status';
  agentTestResult.replaceChildren();
  agentTestResult.hidden = true;
  visionTestResult.replaceChildren();
  visionTestResult.hidden = true;
  updateAgentPreview();
}

async function loadWizard(): Promise<void> {
  setView('loading');
  try {
    const snapshot = await api<AiSetupSnapshot>('/api/admin/ai/setup');
    applySnapshot(snapshot);
    setView('wizard');
    goToStep(1);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      showAccess();
      return;
    }
    showOffline();
  }
}

function showSuccess(result: AiSetupFinishResult): void {
  const name =
    result.agent.displayName || state.snapshot?.agent.displayName || AI_BOT_DISPLAY_NAME;
  successCopy.textContent = `The assistant is on, named ${name} and able to see images. You can start talking to it now.`;
  successEngine.textContent = result.engine.baseUrl || '—';
  successModel.textContent = result.engine.model || 'Engine default';
  successAgent.textContent = `${name} · @${result.agent.username}`;
  successMention.textContent = `@${result.agent.username}`;
  successVision.textContent = result.vision.enabled
    ? `On · up to ${result.vision.maxImages} image${result.vision.maxImages === 1 ? '' : 's'} per message`
    : 'Off';
  state.completed = true;
  updateStepChrome();
  setView('success');
  window.setTimeout(() => focusHeading(successView), 0);
}

function validateStepOne(): string | undefined {
  const baseUrl = baseUrlInput.value.trim();
  const apiKey = apiKeyInput.value.trim();
  const errors: Record<string, string> = {};
  const problem = baseUrlProblem(baseUrl);
  if (problem) errors['engine.baseUrl'] = problem;
  if (apiKey && BAD_KEY_SHAPE.test(apiKey)) {
    errors['engine.apiKey'] = 'The API key cannot contain whitespace or control characters.';
  }
  if (Object.keys(errors).length === 0) return undefined;
  showErrors(errors);
  return Object.values(errors)[0] ?? 'Check the highlighted fields and try again.';
}

async function saveEngineConnection(): Promise<void> {
  const baseUrl = baseUrlInput.value.trim();
  const apiKey = apiKeyInput.value.trim();
  const validation = validateStepOne();
  if (validation) return;
  let connection = state.connection;
  if (!connection || state.connectionSignature !== signature(baseUrl, apiKey)) {
    connection = await runConnectionTest();
  }
  if (!connection) return;
  if (!connection.ok) {
    const errors: Record<string, string> = {};
    if (connection.baseVerdict === 'invalid' || connection.baseVerdict === 'empty') {
      errors['engine.baseUrl'] = connection.baseDetail || connection.detail;
    }
    if (connection.keyVerdict === 'invalid') {
      errors['engine.apiKey'] = connection.keyDetail || connection.detail;
    }
    if (Object.keys(errors).length > 0) {
      showErrors(errors);
    } else {
      showAlert(connection.detail || 'The engine did not accept this connection.');
    }
    return;
  }
  const values: Record<string, unknown> = { AI_Base_URL: baseUrl };
  if (apiKey) values.AI_API_Key = apiKey;
  await api('/api/admin/ai/settings', {
    method: 'PATCH',
    body: JSON.stringify({ values }),
  });
  const changed = baseUrl !== state.saved.baseUrl || apiKey.length > 0;
  if (apiKey) {
    apiKeyInput.value = '';
    if (state.snapshot) state.snapshot.engine.apiKeySource = 'stored';
    updateKeyPlaceholder('stored');
    if (state.connection) state.connectionSignature = signature(baseUrl, '');
  }
  if (changed) {
    state.saved.baseUrl = baseUrl;
    clearTests();
  }
  if (state.snapshot) state.snapshot.engine.baseUrl = baseUrl;
  goToStep(2);
}

async function saveModel(): Promise<void> {
  if (modelSelect.options.length === 0) await ensureModels();
  const chosen = modelSelect.value || '__default__';
  const selection = chosen === '__default__' ? '' : chosen;
  await api('/api/admin/ai/models', {
    method: 'POST',
    body: JSON.stringify({ model: selection }),
  });
  state.modelSelection = selection;
  if (state.snapshot) state.snapshot.engine.modelSelection = selection;
  if (selection !== state.saved.modelSelection) {
    state.saved.modelSelection = selection;
    clearTests();
  }
  goToStep(3);
}

async function saveAgent(): Promise<void> {
  const validation = validateAgentIdentity({
    displayName: agentNameInput.value,
    aliases: aliasesInput.value,
  });
  if (!validation.ok) {
    showErrors(validation.errors, 3);
    return;
  }
  const response = await api<{ agent: AiSetupAgent }>('/api/admin/ai/setup/agent', {
    method: 'PUT',
    body: JSON.stringify({
      displayName: validation.value.displayName,
      aliases: validation.value.aliases.join(', '),
    }),
  });
  const agent = response.agent;
  const aliases = parseAgentAliases(agent.aliases).aliases.join(', ');
  agentNameInput.value = agent.displayName;
  aliasesInput.value = agent.aliases;
  if (state.snapshot) state.snapshot.agent = agent;
  updateAgentPreview();
  if (
    agent.displayName !== state.saved.agentName ||
    aliases !== state.saved.aliases
  ) {
    state.saved.agentName = agent.displayName;
    state.saved.aliases = aliases;
    clearTests();
  }
  goToStep(4);
}

async function saveVision(): Promise<void> {
  if (!visionInput.checked) {
    showErrors(
      { 'vision.enabled': 'Turn on vision to finish the AI agent setup. You can turn it off later in Admin → AI.' },
      4,
    );
    visionInput.focus();
    return;
  }
  const maxImages = Number(visionMaxSelect.value);
  if (!Number.isInteger(maxImages) || maxImages < 1 || maxImages > 16) {
    showErrors({ 'vision.maxImages': 'Choose how many images the agent may receive.' }, 4);
    visionMaxSelect.focus();
    return;
  }
  const timezone = timezoneSelect.value;
  if (!isValidTimezone(timezone)) {
    showErrors({ 'vision.timezone': 'Choose a valid IANA timezone.' }, 4);
    timezoneSelect.focus();
    return;
  }
  await api('/api/admin/ai/settings', {
    method: 'PATCH',
    body: JSON.stringify({
      values: {
        AI_Vision_Enabled: true,
        AI_Vision_Max_Images: maxImages,
        AI_Timezone: timezone,
      },
    }),
  });
  const changed =
    !state.saved.visionEnabled ||
    maxImages !== state.saved.visionMaxImages ||
    timezone !== state.saved.timezone;
  if (changed) {
    state.saved.visionEnabled = true;
    state.saved.visionMaxImages = maxImages;
    state.saved.timezone = timezone;
    clearTests();
  }
  if (state.snapshot) {
    state.snapshot.engine.visionEnabled = true;
    state.snapshot.engine.visionMaxImages = maxImages;
    state.snapshot.timezone = timezone;
  }
  goToStep(5);
}

async function finishSetup(): Promise<void> {
  if (state.agentTest?.ok !== true) {
    showAlert('Send the message test before finishing.');
    agentTestButton.focus();
    return;
  }
  const result = await api<AiSetupFinishResult>('/api/admin/ai/setup/finish', {
    method: 'POST',
  });
  showSuccess(result);
}

async function handleNext(): Promise<void> {
  switch (state.step) {
    case 1:
      await saveEngineConnection();
      break;
    case 2:
      await saveModel();
      break;
    case 3:
      await saveAgent();
      break;
    case 4:
      await saveVision();
      break;
    default:
      await finishSetup();
      break;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  void withBusy(state.step === 5 ? 'finish' : 'step', handleNext);
});

backButton.addEventListener('click', () => {
  if (busy || state.step === 1) return;
  goToStep(state.step - 1);
});

retryButton.addEventListener('click', () => {
  void loadWizard();
});

connectionTestButton.addEventListener('click', () => {
  void withBusy('connection', async () => {
    await runConnectionTest();
  });
});

agentTestButton.addEventListener('click', () => {
  void withBusy('test-agent', runAgentTest);
});

visionTestButton.addEventListener('click', () => {
  void withBusy('test-vision', runVisionTest);
});

baseUrlInput.addEventListener('input', () => {
  clearFieldError('engine.baseUrl');
  invalidateConnection();
});
apiKeyInput.addEventListener('input', () => {
  clearFieldError('engine.apiKey');
  invalidateConnection();
});
modelSelect.addEventListener('change', () => {
  clearFieldError('model.selection');
  state.modelSelection = modelSelect.value === '__default__' ? '' : modelSelect.value;
});
agentNameInput.addEventListener('input', () => {
  clearFieldError('agent.displayName');
  updateAgentPreview();
});
aliasesInput.addEventListener('input', () => {
  clearFieldError('agent.aliases');
  updateAgentPreview();
});
visionInput.addEventListener('change', () => {
  clearFieldError('vision.enabled');
});
visionMaxSelect.addEventListener('change', () => {
  clearFieldError('vision.maxImages');
});
timezoneSelect.addEventListener('change', () => {
  clearFieldError('vision.timezone');
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-wizard-reveal]')) {
  button.addEventListener('click', () => {
    const targetId = button.dataset.wizardReveal;
    if (!targetId) return;
    const target = document.getElementById(targetId);
    if (!(target instanceof HTMLInputElement)) return;
    const showing = target.type === 'text';
    target.type = showing ? 'password' : 'text';
    button.textContent = showing ? 'Show' : 'Hide';
    button.setAttribute('aria-label', showing ? 'Show API key' : 'Hide API key');
    target.focus();
  });
}

void loadWizard();
