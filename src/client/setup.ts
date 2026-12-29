import {
  SETUP_DEFAULTS,
  starterChannelName,
  validateSetupCompletion,
  type SetupValidation,
} from '../shared/setup.js';
import { IANA_TIMEZONES, isValidTimezone } from '../shared/timezone.js';
import {
  createPasskeyCredential,
  passkeyErrorMessage,
  passkeysSupported,
} from './passkeys.js';
import type {
  PasskeyCreationOptions,
  PasskeyRegistrationResponseJSON,
} from '../shared/passkeys.js';

type View = 'loading' | 'link' | 'wizard' | 'offline' | 'complete' | 'success';

interface SessionPayload {
  defaults?: { fileSharing?: unknown; detailedReadReceipts?: unknown; timezone?: unknown };
}

interface CompletionPayload {
  admin?: { username?: unknown; displayName?: unknown };
  room?: { name?: unknown; displayName?: unknown };
  signedIn?: unknown;
  passkey?: unknown;
}

interface ErrorPayload {
  error?: unknown;
  code?: unknown;
  fields?: unknown;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`setup page is missing #${id}`);
  return element as T;
}

const loadingView = byId<HTMLElement>('setup-loading');
const linkView = byId<HTMLElement>('setup-link-view');
const offlineView = byId<HTMLElement>('setup-offline-view');
const completeView = byId<HTMLElement>('setup-complete-view');
const successView = byId<HTMLElement>('setup-success');
const form = byId<HTMLFormElement>('setup-form');
const linkForm = byId<HTMLFormElement>('setup-link-form');
const linkHeading = byId<HTMLElement>('setup-link-heading');
const linkCopy = byId<HTMLElement>('setup-link-copy');
const linkInput = byId<HTMLInputElement>('setup-link-input');
const linkError = byId<HTMLElement>('setup-link-error');
const linkSubmit = byId<HTMLButtonElement>('setup-link-submit');
const retryButton = byId<HTMLButtonElement>('setup-retry');

const alertBox = byId<HTMLElement>('setup-alert');
const backButton = byId<HTMLButtonElement>('setup-back');
const nextButton = byId<HTMLButtonElement>('setup-next');
const nextLabel = byId<HTMLElement>('setup-next-label');
const submitHelp = byId<HTMLElement>('setup-submit-help');

const displayNameInput = byId<HTMLInputElement>('setup-display-name');
const usernameInput = byId<HTMLInputElement>('setup-username');
const passwordInput = byId<HTMLInputElement>('setup-password');
const confirmInput = byId<HTMLInputElement>('setup-confirm-password');
const passkeySection = byId<HTMLElement>('setup-passkey-section');
const passkeyNameInput = byId<HTMLInputElement>('setup-passkey-name');
const passkeyAddButton = byId<HTMLButtonElement>('setup-passkey-add');
const passkeyStatus = byId<HTMLElement>('setup-passkey-status');
const passkeyError = byId<HTMLElement>('setup-passkey-error');
const passkeyAdded = byId<HTMLElement>('setup-passkey-added');
const passkeyAddedName = byId<HTMLElement>('setup-passkey-added-name');
const passkeyRemoveButton = byId<HTMLButtonElement>('setup-passkey-remove');
const channelTitleInput = byId<HTMLInputElement>('setup-channel-title');
const channelTopicInput = byId<HTMLTextAreaElement>('setup-channel-topic');
const channelPrivateInput = byId<HTMLInputElement>('setup-channel-private');
const filesInput = byId<HTMLInputElement>('setup-files');
const receiptsInput = byId<HTMLInputElement>('setup-detailed-receipts');
const timezoneSelect = byId<HTMLSelectElement>('setup-timezone');
const channelSlug = byId<HTMLElement>('setup-channel-slug');

const reviewAdmin = byId<HTMLElement>('setup-review-admin');
const reviewAdminUsername = byId<HTMLElement>('setup-review-admin-username');
const reviewChannel = byId<HTMLElement>('setup-review-channel');
const reviewChannelDetail = byId<HTMLElement>('setup-review-channel-detail');
const reviewOptions = byId<HTMLElement>('setup-review-options');
const successAdmin = byId<HTMLElement>('setup-success-admin');
const successChannel = byId<HTMLElement>('setup-success-channel');
const successCopy = byId<HTMLElement>('setup-success-copy');
const openWorkspace = byId<HTMLAnchorElement>('setup-open-workspace');
const aiOptional = byId<HTMLElement>('setup-ai-optional');

const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-setup-panel]'));
const stepIndicators = Array.from(
  document.querySelectorAll<HTMLElement>('[data-setup-step-indicator]'),
);
const mobileStep = byId<HTMLElement>('setup-mobile-step');
const mobileBars = Array.from(document.querySelectorAll<HTMLElement>('[data-setup-bar]'));

const fieldErrorElements = Array.from(
  document.querySelectorAll<HTMLElement>('[data-error-for]'),
);
const fieldErrors = new Map<string, HTMLElement>();
for (const element of fieldErrorElements) {
  const key = element.dataset.errorFor;
  if (key) fieldErrors.set(key, element);
}

type SetupControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const inputForError = new Map<string, SetupControl>([
  ['admin.displayName', displayNameInput],
  ['admin.username', usernameInput],
  ['admin.password', passwordInput],
  ['admin.confirmPassword', confirmInput],
  ['channel.title', channelTitleInput],
  ['channel.topic', channelTopicInput],
  ['channel.isPrivate', channelPrivateInput],
  ['options.timezone', timezoneSelect],
]);
const inputOrder: SetupControl[] = [
  displayNameInput,
  usernameInput,
  passwordInput,
  confirmInput,
  channelTitleInput,
  channelTopicInput,
  channelPrivateInput,
  timezoneSelect,
];

let step = 1;
let busy = false;
let bootstrapToken: string | undefined;
let stagedPasskey:
  | { flowId: string; credential: PasskeyRegistrationResponseJSON; name: string }
  | undefined;
let passkeyBusy = false;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function tokenFromFragment(): string | undefined {
  const hash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  if (!hash) return undefined;
  const value = new URLSearchParams(hash).get('token')?.trim();
  return value && value.length > 0 ? value : undefined;
}

function tokenFromPastedLink(value: string): string | undefined {
  const raw = value.trim();
  if (!raw) return undefined;
  if (/^[A-Za-z0-9_-]{20,}$/.test(raw)) return raw;
  try {
    const url = new URL(raw);
    const fragment = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    const token = new URLSearchParams(fragment).get('token')?.trim();
    return token && token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}

function setView(view: View): void {
  loadingView.hidden = view !== 'loading';
  linkView.hidden = view !== 'link';
  offlineView.hidden = view !== 'offline';
  completeView.hidden = view !== 'complete';
  successView.hidden = view !== 'success';
  form.hidden = view !== 'wizard';
}

function focusHeading(root: HTMLElement): void {
  const heading = root.querySelector<HTMLElement>('h1');
  if (!heading) return;
  heading.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'auto' });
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
  passkeyError.textContent = '';
  passkeyError.hidden = true;
  for (const input of inputForError.values()) input.removeAttribute('aria-invalid');
  alertBox.textContent = '';
  alertBox.hidden = true;
}

function clearFieldError(key: string): void {
  const element = fieldErrors.get(key);
  if (element) {
    element.textContent = '';
    element.hidden = true;
  }
  inputForError.get(key)?.removeAttribute('aria-invalid');
  const anyVisible = fieldErrorElements.some((entry) => !entry.hidden);
  if (!anyVisible) {
    alertBox.hidden = true;
    alertBox.textContent = '';
  }
}

function errorStep(key: string): number {
  if (key.startsWith('admin.') || key === 'admin') return 1;
  if (key.startsWith('channel.') || key === 'channel') return 2;
  if (key.startsWith('options.') || key === 'options') return 3;
  return 0;
}

function earliestErrorStep(errors: Record<string, string>): number {
  let earliest = 0;
  for (const key of Object.keys(errors)) {
    const candidate = errorStep(key);
    if (candidate > 0 && (earliest === 0 || candidate < earliest)) earliest = candidate;
  }
  return earliest;
}

function errorsForStep(errors: Record<string, string>, forStep: number): Record<string, string> {
  const visible: Record<string, string> = {};
  for (const [key, message] of Object.entries(errors)) {
    if (key === 'form' || errorStep(key) === forStep || errorStep(key) === 0) {
      visible[key] = message;
    }
  }
  return visible;
}

function showErrors(errors: Record<string, string>, forStep: number): void {
  clearFieldErrors();
  const general: string[] = [];
  for (const [key, message] of Object.entries(errors)) {
    if (key === 'form' || errorStep(key) === 0) {
      general.push(message);
      continue;
    }
    if (errorStep(key) !== forStep) continue;
    const errorElement = fieldErrors.get(key);
    if (errorElement) {
      errorElement.textContent = message;
      errorElement.hidden = false;
      inputForError.get(key)?.setAttribute('aria-invalid', 'true');
    } else {
      general.push(message);
    }
  }
  if (general.length > 0) showAlert([...new Set(general)].join(' '));
  else showAlert('Check the highlighted fields and try again.');
  const firstInvalid = inputOrder.find(
    (input) =>
      input.getAttribute('aria-invalid') === 'true' ||
      (input === channelPrivateInput && fieldErrors.get('channel.isPrivate')?.hidden === false),
  );
  firstInvalid?.focus();
}

function showLinkView(options: {
  heading: string;
  copy: string;
  error?: string;
}): void {
  setView('link');
  linkHeading.textContent = options.heading;
  linkCopy.textContent = options.copy;
  linkError.textContent = options.error ?? '';
  linkError.hidden = !options.error;
  linkSubmit.disabled = false;
  linkInput.disabled = false;
  window.setTimeout(() => linkInput.focus(), 0);
}

function showOffline(): void {
  setView('offline');
  window.setTimeout(() => focusHeading(offlineView), 0);
}

function showComplete(): void {
  bootstrapToken = undefined;
  clearSecrets();
  setView('complete');
  window.setTimeout(() => focusHeading(completeView), 0);
}

function clearSecrets(): void {
  passwordInput.value = '';
  confirmInput.value = '';
  stagedPasskey = undefined;
  setPasskeyError();
  renderStagedPasskey();
}

function setPasskeyError(message?: string): void {
  passkeyError.textContent = message ?? '';
  passkeyError.hidden = !message;
}

function renderStagedPasskey(): void {
  passkeyAdded.hidden = !stagedPasskey;
  passkeyAddButton.hidden = Boolean(stagedPasskey);
  passkeyNameInput.disabled = Boolean(stagedPasskey);
  if (stagedPasskey) {
    passkeyAddedName.textContent = stagedPasskey.name;
    passkeyStatus.textContent =
      'Passkey ready. It will sign you in as the administrator once setup finishes.';
  } else {
    passkeyStatus.textContent = '';
  }
}

function clearStagedPasskey(): void {
  stagedPasskey = undefined;
  setPasskeyError();
  renderStagedPasskey();
}

async function addSetupPasskey(): Promise<void> {
  if (passkeyBusy || busy) return;
  if (!passkeysSupported()) {
    setPasskeyError(
      'Passkeys need an HTTPS domain name or localhost; this browser cannot create one here.',
    );
    return;
  }
  setPasskeyError();
  passkeyBusy = true;
  passkeyAddButton.disabled = true;
  passkeyStatus.textContent = 'Waiting for your device…';
  try {
    let response: Response;
    try {
      response = await fetch('/api/setup/passkey/options', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: usernameInput.value.trim(),
          displayName: displayNameInput.value.trim(),
        }),
      });
    } catch {
      throw new Error('We couldn’t reach the server to start the passkey.');
    }
    const payload = (await response.json().catch(() => ({}))) as {
      flowId?: unknown;
      options?: unknown;
      error?: unknown;
    };
    if (!response.ok) {
      if (response.status === 401) {
        bootstrapToken = undefined;
        clearSecrets();
        showLinkView({
          heading: 'That setup link has expired',
          copy: 'Nothing was saved. Issue a fresh setup link on the server, then paste it here to continue.',
          error: 'The setup link is not valid or has expired.',
        });
        return;
      }
      if (response.status === 410) {
        showComplete();
        return;
      }
      throw new Error(
        typeof payload.error === 'string' ? payload.error : 'The passkey could not be started.',
      );
    }
    const flowId = typeof payload.flowId === 'string' ? payload.flowId : '';
    const options =
      payload.options && typeof payload.options === 'object' && !Array.isArray(payload.options)
        ? (payload.options as PasskeyCreationOptions)
        : undefined;
    if (!flowId || !options) throw new Error('The passkey could not be started.');
    const credential = await createPasskeyCredential(options);
    stagedPasskey = {
      flowId,
      credential,
      name: passkeyNameInput.value.trim().slice(0, 60) || 'This device',
    };
    setPasskeyError();
    renderStagedPasskey();
  } catch (error) {
    passkeyStatus.textContent = '';
    setPasskeyError(
      passkeyErrorMessage(
        error,
        error instanceof Error ? error.message : 'The passkey could not be added.',
      ),
    );
  } finally {
    passkeyBusy = false;
    passkeyAddButton.disabled = Boolean(stagedPasskey);
  }
}

function setBusy(value: boolean): void {
  busy = value;
  nextButton.disabled = value;
  backButton.disabled = value;
  form.setAttribute('aria-busy', value ? 'true' : 'false');
  backButton.hidden = value || step === 1;
}

function localTimezone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (isValidTimezone(zone)) return zone;
  } catch {
    // Fall through to the server default.
  }
  return undefined;
}

function populateTimezones(selected: string): void {
  timezoneSelect.replaceChildren();
  for (const zone of IANA_TIMEZONES) {
    const option = document.createElement('option');
    option.value = zone;
    option.textContent = zone;
    timezoneSelect.append(option);
  }
  if (!IANA_TIMEZONES.includes(selected)) {
    const current = document.createElement('option');
    current.value = selected;
    current.textContent = selected;
    timezoneSelect.append(current);
  }
  timezoneSelect.value = selected;
}

function defaultOptions(payload: SessionPayload | undefined): void {
  const defaults = payload?.defaults;
  filesInput.checked =
    typeof defaults?.fileSharing === 'boolean' ? defaults.fileSharing : SETUP_DEFAULTS.fileSharing;
  receiptsInput.checked =
    typeof defaults?.detailedReadReceipts === 'boolean'
      ? defaults.detailedReadReceipts
      : SETUP_DEFAULTS.detailedReadReceipts;
  const fromPayload =
    typeof defaults?.timezone === 'string' && isValidTimezone(defaults.timezone)
      ? defaults.timezone
      : undefined;
  const selected = localTimezone() ?? fromPayload ?? SETUP_DEFAULTS.timezone;
  populateTimezones(selected);
}

function updateStepChrome(): void {
  for (const panel of panels) {
    panel.hidden = Number(panel.dataset.setupPanel) !== step;
  }
  for (const indicator of stepIndicators) {
    const index = Number(indicator.dataset.setupStepIndicator);
    const dot = indicator.querySelector<HTMLElement>('.setup-step-dot');
    indicator.classList.toggle('is-complete', index < step);
    indicator.classList.toggle('is-current', index === step);
    if (index === step) indicator.setAttribute('aria-current', 'step');
    else indicator.removeAttribute('aria-current');
    if (dot) dot.textContent = index < step ? '✓' : String(index);
  }
  for (const bar of mobileBars) {
    const index = Number(bar.dataset.setupBar);
    bar.classList.toggle('is-done', index < step);
    bar.classList.toggle('is-current', index === step);
  }
  mobileStep.textContent = `Step ${step} of 4`;
  backButton.hidden = step === 1 || busy;
  nextLabel.textContent = step === 4 ? 'Finish setup' : 'Continue';
  submitHelp.textContent =
    step === 4
      ? 'Finishing creates the account and channel together. Setup can complete only once.'
      : 'You can go back and change any answer before finishing.';
}

function fillReview(): void {
  const displayName = displayNameInput.value.trim();
  const username = usernameInput.value.trim();
  reviewAdmin.textContent = displayName || '—';
  reviewAdminUsername.textContent = username
    ? `@${username}${stagedPasskey ? ' · Passkey added' : ''}`
    : '—';

  const title = channelTitleInput.value.trim();
  const slug = starterChannelName(title);
  reviewChannel.textContent = title ? `#${title}` : '—';
  reviewChannelDetail.textContent = `${slug ? `#${slug}` : 'No address yet'} · ${
    channelPrivateInput.checked ? 'Private' : 'Public'
  }`;

  reviewOptions.textContent = `File attachments ${
    filesInput.checked ? 'on' : 'off'
  } · Detailed read receipts ${receiptsInput.checked ? 'on' : 'off'
  } · Timezone ${timezoneSelect.value}`;
}

function goToStep(nextStep: number, focus = true): void {
  step = nextStep;
  clearFieldErrors();
  updateStepChrome();
  if (step === 4) fillReview();
  if (focus) {
    const panel = panels.find((entry) => Number(entry.dataset.setupPanel) === step);
    if (panel) window.setTimeout(() => focusHeading(panel), 0);
  }
}

function startWizard(payload: SessionPayload | undefined): void {
  defaultOptions(payload);
  setView('wizard');
  goToStep(1);
}

function readPayload(): unknown {
  return {
    admin: {
      displayName: displayNameInput.value,
      username: usernameInput.value,
      password: passwordInput.value,
    },
    channel: {
      title: channelTitleInput.value,
      topic: channelTopicInput.value.trim().length > 0 ? channelTopicInput.value : null,
      isPrivate: channelPrivateInput.checked,
    },
    options: {
      fileSharing: filesInput.checked,
      detailedReadReceipts: receiptsInput.checked,
      timezone: timezoneSelect.value,
    },
  };
}

function validationWithConfirmation(): SetupValidation {
  const validation = validateSetupCompletion(readPayload());
  if (validation.ok) {
    if (passwordInput.value !== confirmInput.value) {
      return {
        ok: false,
        errors: { 'admin.confirmPassword': 'The passwords do not match.' },
      };
    }
    return validation;
  }
  const errors = { ...validation.errors };
  if (passwordInput.value !== confirmInput.value) {
    errors['admin.confirmPassword'] = 'The passwords do not match.';
  }
  return { ok: false, errors };
}

function showWizardErrors(errors: Record<string, string>, targetStep = step): void {
  const visible = errorsForStep(errors, targetStep);
  showErrors(visible, targetStep);
}

function retrySeconds(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;
  const value = Number(header);
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined;
}

async function sessionRequest(token: string | undefined, source: 'startup' | 'link'): Promise<void> {
  setView('loading');
  linkSubmit.disabled = true;
  linkInput.disabled = true;
  const headers: Record<string, string> = {};
  if (token) headers['X-Setup-Token'] = token;
  try {
    const response = await fetch('/api/setup/session', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
    });
    if (response.ok) {
      const payload = (await response.json().catch(() => ({}))) as SessionPayload;
      bootstrapToken = undefined;
      startWizard(payload);
      return;
    }
    if (response.status === 410) {
      showComplete();
      return;
    }
    if (response.status === 401) {
      bootstrapToken = undefined;
      if (!token && source === 'startup') {
        showLinkView({
          heading: 'Use your setup link',
          copy: 'Open the link that the installer printed, or paste it below.',
        });
      } else {
        showLinkView({
          heading: 'That setup link can’t be used',
          copy: 'It may have expired or been replaced by a newer one. Paste the latest link from the installer, or issue a fresh link on the server.',
          error: 'The setup link is not valid or has expired.',
        });
      }
      return;
    }
    if (response.status === 429) {
      const wait = retrySeconds(response);
      bootstrapToken = token;
      showLinkView({
        heading: 'Too many attempts',
        copy: 'Wait a moment, then paste the latest setup link to try again.',
        error: wait
          ? `Too many attempts. Try again in ${wait} seconds.`
          : 'Too many attempts. Wait a moment and try again.',
      });
      return;
    }
    if (response.status >= 500) {
      showOffline();
      return;
    }
    showLinkView({
      heading: 'We couldn’t check that link',
      copy: 'Try the latest setup link again.',
      error: 'This link could not be checked.',
    });
  } catch {
    showOffline();
  } finally {
    if (!form.hidden) {
      // The wizard view owns the controls now.
    } else {
      linkSubmit.disabled = false;
      linkInput.disabled = false;
    }
  }
}

async function submitSetup(): Promise<void> {
  if (busy) return;
  setBusy(true);
  try {
    const response = await fetch('/api/setup/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        ...(readPayload() as Record<string, unknown>),
        ...(stagedPasskey ? { passkey: stagedPasskey } : {}),
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as ErrorPayload & CompletionPayload;
    if (response.status === 201) {
      showSuccess(payload);
      return;
    }
    if (response.status === 401) {
      bootstrapToken = undefined;
      clearSecrets();
      showLinkView({
        heading: 'That setup link has expired',
        copy: 'Nothing was saved. Issue a fresh setup link on the server, then paste it here to continue.',
        error: 'The setup link is not valid or has expired.',
      });
      return;
    }
    if (response.status === 409 || response.status === 410) {
      showComplete();
      return;
    }
    if (response.status === 429) {
      const wait = retrySeconds(response);
      showAlert(
        wait
          ? `Too many attempts. Try again in ${wait} seconds.`
          : 'Too many attempts. Wait a moment and try again.',
      );
      return;
    }
    if (response.status === 400) {
      if (payload.code === 'setup_passkey_invalid') clearStagedPasskey();
      const fields = asRecord(payload.fields);
      const errors: Record<string, string> = {};
      if (fields) {
        for (const [key, message] of Object.entries(fields)) {
          if (typeof message === 'string') errors[key] = message;
        }
      }
      if (Object.keys(errors).length > 0) {
        const target = earliestErrorStep(errors) || step;
        if (target !== step) goToStep(target, false);
        showWizardErrors(errors, target);
      } else {
        showAlert(text(payload.error) || 'Check the form and try again.');
      }
      return;
    }
    showAlert(
      response.status >= 500
        ? 'Setup wasn’t saved. Check the server logs, then try Finish setup again.'
        : 'We couldn’t finish setting up. Your answers are still here; try again.',
    );
  } catch {
    showAlert(
      'We couldn’t confirm whether setup was saved. Your answers are still here. Try Finish setup again — it can complete only once.',
    );
  } finally {
    setBusy(false);
  }
}

function showSuccess(payload: CompletionPayload): void {
  clearSecrets();
  bootstrapToken = undefined;
  const admin = asRecord(payload.admin);
  const room = asRecord(payload.room);
  const adminName = text(admin?.displayName);
  const username = text(admin?.username);
  successAdmin.textContent = [adminName, username ? `@${username}` : '']
    .filter((part) => part.length > 0)
    .join(' · ') || '—';
  const channelName = text(room?.displayName) || text(room?.name);
  successChannel.textContent = channelName ? `#${channelName}` : '—';
  const signedIn = payload.signedIn === true;
  const passkey = payload.passkey === true;
  successCopy.textContent = `${
    signedIn
      ? 'The administrator account and starter channel are created. You are signed in and can start talking.'
      : 'The administrator account and starter channel are created. Sign in to continue.'
  }${passkey ? ' You can also sign in with the passkey you added.' : ''}`;
  openWorkspace.href = signedIn ? '/' : '/login';
  openWorkspace.textContent = signedIn ? 'Open Inumio' : 'Sign in to Inumio';
  // The AI agent wizard needs the administrator session; offer it only once setup has
  // actually signed this browser in. If sign-in failed, Admin → AI is the normal path.
  aiOptional.hidden = !signedIn;
  for (const indicator of stepIndicators) {
    indicator.classList.add('is-complete');
    indicator.classList.remove('is-current');
    indicator.removeAttribute('aria-current');
    const dot = indicator.querySelector<HTMLElement>('.setup-step-dot');
    if (dot) dot.textContent = '✓';
  }
  setView('success');
  window.setTimeout(() => focusHeading(successView), 0);
}

function updateChannelPreview(): void {
  const slug = starterChannelName(channelTitleInput.value);
  const strong = channelSlug.querySelector<HTMLElement>('strong');
  if (strong) strong.textContent = slug.length > 0 ? `#${slug}` : '—';
  channelSlug.classList.toggle('is-empty', slug.length === 0);
  clearFieldError('channel.title');
}

linkForm.addEventListener('submit', (event) => {
  event.preventDefault();
  linkError.hidden = true;
  const token = tokenFromPastedLink(linkInput.value);
  if (!token) {
    linkError.textContent = 'Paste the complete setup link, including its #token part.';
    linkError.hidden = false;
    linkInput.focus();
    return;
  }
  bootstrapToken = token;
  linkInput.value = '';
  void sessionRequest(token, 'link');
});

retryButton.addEventListener('click', () => {
  void sessionRequest(bootstrapToken, bootstrapToken ? 'link' : 'startup');
});

passkeyAddButton.addEventListener('click', () => void addSetupPasskey());
passkeyRemoveButton.addEventListener('click', () => {
  if (passkeyBusy || busy) return;
  clearStagedPasskey();
  passkeyStatus.textContent = 'Passkey removed. You can add another or finish setup without one.';
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  clearFieldErrors();
  const validation = validationWithConfirmation();
  if (!validation.ok) {
    const target = earliestErrorStep(validation.errors) || step;
    if (target !== step) goToStep(target, false);
    showWizardErrors(validation.errors, target);
    return;
  }
  if (step < 4) {
    goToStep(step + 1);
    return;
  }
  void submitSetup();
});

backButton.addEventListener('click', () => {
  if (busy || step === 1) return;
  goToStep(step - 1);
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-setup-goto]')) {
  button.addEventListener('click', () => {
    const target = Number(button.dataset.setupGoto);
    if (Number.isInteger(target) && target >= 1 && target <= 4) goToStep(target);
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-reveal]')) {
  button.addEventListener('click', () => {
    const targetId = button.dataset.reveal;
    if (!targetId) return;
    const target = document.getElementById(targetId);
    if (!(target instanceof HTMLInputElement)) return;
    const showing = target.type === 'text';
    target.type = showing ? 'password' : 'text';
    button.textContent = showing ? 'Show' : 'Hide';
    const label = targetId === 'setup-confirm-password' ? 'password confirmation' : 'password';
    button.setAttribute('aria-label', showing ? `Show ${label}` : `Hide ${label}`);
    target.focus();
  });
}

const inputsWithErrors: Array<[SetupControl, string]> = [
  [displayNameInput, 'admin.displayName'],
  [usernameInput, 'admin.username'],
  [passwordInput, 'admin.password'],
  [confirmInput, 'admin.confirmPassword'],
  [channelTitleInput, 'channel.title'],
  [channelTopicInput, 'channel.topic'],
  [channelPrivateInput, 'channel.isPrivate'],
  [timezoneSelect, 'options.timezone'],
];
for (const [input, key] of inputsWithErrors) {
  input.addEventListener('input', () => clearFieldError(key));
  input.addEventListener('change', () => clearFieldError(key));
}

channelTitleInput.addEventListener('input', updateChannelPreview);
filesInput.addEventListener('change', () => {
  if (step === 4) fillReview();
});
receiptsInput.addEventListener('change', () => {
  if (step === 4) fillReview();
});
channelPrivateInput.addEventListener('change', () => {
  if (step === 4) fillReview();
});
timezoneSelect.addEventListener('change', () => {
  if (step === 4) fillReview();
});
for (const input of [displayNameInput, usernameInput, channelTitleInput, channelTopicInput]) {
  input.addEventListener('input', () => {
    if (step === 4) fillReview();
  });
}

passkeySection.hidden = !passkeysSupported();
renderStagedPasskey();

// A setup link carries its credential in the fragment, which never reaches the server
// or a proxy. Consume it into memory immediately and remove it from the address bar.
const initialToken = tokenFromFragment();
if (initialToken) {
  bootstrapToken = initialToken;
  window.history.replaceState(null, '', window.location.pathname);
}
void sessionRequest(initialToken, 'startup');
