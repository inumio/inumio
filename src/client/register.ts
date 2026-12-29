import {
  REGISTRATION_RESUME_KEY,
  validateRegistration,
  validateRegistrationAccount,
  type RegistrationInput,
} from '../shared/registration.js';
import {
  parseRegistrationResume,
  serializeRegistrationResume,
  type RegistrationResume,
} from '../shared/registration-resume.js';
import {
  createPasskeyCredential,
  passkeyErrorMessage,
  passkeysSupported,
} from './passkeys.js';
import type {
  PasskeyCreationOptions,
  PasskeyRegistrationResponseJSON,
} from '../shared/passkeys.js';

class RegistrationApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fields: Record<string, string> | undefined;

  constructor(
    status: number,
    message: string,
    code?: string,
    fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'RegistrationApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`registration page is missing #${id}`);
  return element as T;
}

const loadingView = byId<HTMLElement>('register-loading');
const offlineView = byId<HTMLElement>('register-offline');
const closedView = byId<HTMLElement>('register-closed');
const form = byId<HTMLFormElement>('register-form');
const recoveryView = byId<HTMLElement>('register-recovery');
const completeView = byId<HTMLElement>('register-complete');
const alertBox = byId<HTMLElement>('register-alert');
const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-register-panel]'));
const indicators = Array.from(
  document.querySelectorAll<HTMLElement>('[data-register-step-indicator]'),
);
const mobileBars = Array.from(document.querySelectorAll<HTMLElement>('[data-register-bar]'));
const mobileStep = byId<HTMLElement>('register-mobile-step');
const nameInput = byId<HTMLInputElement>('register-name');
const usernameInput = byId<HTMLInputElement>('register-username');
const emailInput = byId<HTMLInputElement>('register-email');
const passwordInput = byId<HTMLInputElement>('register-password');
const confirmInput = byId<HTMLInputElement>('register-confirm-password');
const backButton = byId<HTMLButtonElement>('register-back');
const nextButton = byId<HTMLButtonElement>('register-next');
const nextLabel = byId<HTMLElement>('register-next-label');
const submitHelp = byId<HTMLElement>('register-submit-help');
const retryButton = byId<HTMLButtonElement>('register-retry');
const codeList = byId<HTMLUListElement>('register-code-list');
const copyButton = byId<HTMLButtonElement>('register-copy');
const copyStatus = byId<HTMLElement>('register-copy-status');
const savedCheck = byId<HTMLInputElement>('register-codes-saved');
const finishButton = byId<HTMLButtonElement>('register-finish');
const completeName = byId<HTMLElement>('register-complete-name');
const completeUsername = byId<HTMLElement>('register-complete-username');
const passkeySection = byId<HTMLElement>('register-passkey-section');
const passkeyNameInput = byId<HTMLInputElement>('register-passkey-name');
const passkeyAddButton = byId<HTMLButtonElement>('register-passkey-add');
const passkeyStatus = byId<HTMLElement>('register-passkey-status');
const passkeyError = byId<HTMLElement>('register-passkey-error');
const passkeyAdded = byId<HTMLElement>('register-passkey-added');
const passkeyAddedName = byId<HTMLElement>('register-passkey-added-name');
const passkeyRemoveButton = byId<HTMLButtonElement>('register-passkey-remove');
const recoveryPasskeyNote = byId<HTMLElement>('register-recovery-passkey');

const errorElements = Array.from(
  document.querySelectorAll<HTMLElement>('[data-register-error]'),
);
const fields = [
  'displayName',
  'username',
  'email',
  'password',
  'confirmPassword',
] as const;
type FieldName = (typeof fields)[number];

let step = 1;
let busy = false;
let account: Pick<RegistrationInput, 'displayName' | 'username' | 'email'> | undefined;
let recoveryCodes: string[] = [];
let stagedPasskey:
  | { flowId: string; credential: PasskeyRegistrationResponseJSON; name: string }
  | undefined;
let passkeyBusy = false;

/**
 * The recovery codes exist only in this tab until the person saves them. Keeping the
 * resume state in sessionStorage (never localStorage, never the password) means a
 * refresh during the recovery step shows the same codes instead of a dead-end form,
 * and closing the tab forgets them.
 */
function clearRegistrationResume(): void {
  try {
    window.sessionStorage.removeItem(REGISTRATION_RESUME_KEY);
  } catch {
    // Storage can be unavailable (private mode); the in-memory flow still works.
  }
}

function saveRegistrationResume(codes: string[], passkey = false): void {
  if (!account) return;
  const resume: RegistrationResume = {
    username: account.username,
    displayName: account.displayName,
    ...(account.email ? { email: account.email } : {}),
    recoveryCodes: codes,
    ...(passkey ? { passkey: true } : {}),
    savedAt: Date.now(),
  };
  try {
    window.sessionStorage.setItem(REGISTRATION_RESUME_KEY, serializeRegistrationResume(resume));
  } catch {
    // Without storage a refresh cannot restore the codes; the current tab still shows them.
  }
}

function loadRegistrationResume(): RegistrationResume | undefined {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(REGISTRATION_RESUME_KEY);
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  const resume = parseRegistrationResume(raw);
  // Malformed, expired or future-dated data falls back to the normal flow.
  if (!resume) clearRegistrationResume();
  return resume;
}

function resumeRegistration(): boolean {
  const resume = loadRegistrationResume();
  if (!resume) return false;
  account = {
    username: resume.username,
    displayName: resume.displayName,
    email: resume.email ?? null,
  };
  showRecovery(resume.recoveryCodes, resume.passkey === true);
  return true;
}

function setView(view: 'loading' | 'offline' | 'closed' | 'form' | 'recovery' | 'complete'): void {
  loadingView.hidden = view !== 'loading';
  offlineView.hidden = view !== 'offline';
  closedView.hidden = view !== 'closed';
  form.hidden = view !== 'form';
  recoveryView.hidden = view !== 'recovery';
  completeView.hidden = view !== 'complete';
}

function setBusy(value: boolean): void {
  busy = value;
  nextButton.disabled = value;
  backButton.disabled = value;
  nextLabel.textContent =
    value ? 'Creating account…' : step === 2 ? 'Create account' : 'Continue';
}

function clearErrors(): void {
  alertBox.hidden = true;
  alertBox.textContent = '';
  passkeyError.hidden = true;
  passkeyError.textContent = '';
  for (const element of errorElements) {
    element.hidden = true;
    element.textContent = '';
  }
  for (const input of [nameInput, usernameInput, emailInput, passwordInput, confirmInput]) {
    input.removeAttribute('aria-invalid');
  }
}

function showFieldError(field: FieldName, message: string): void {
  const element = errorElements.find((entry) => entry.dataset.registerError === field);
  if (element) {
    element.textContent = message;
    element.hidden = false;
  }
  const input = {
    displayName: nameInput,
    username: usernameInput,
    email: emailInput,
    password: passwordInput,
    confirmPassword: confirmInput,
  }[field];
  input.setAttribute('aria-invalid', 'true');
}

function showErrors(errors: Record<string, string>): void {
  let firstField: FieldName | undefined;
  for (const [key, message] of Object.entries(errors)) {
    if (fields.includes(key as FieldName)) {
      showFieldError(key as FieldName, message);
      if (!firstField) firstField = key as FieldName;
    } else {
      alertBox.textContent = message;
      alertBox.hidden = false;
    }
  }
  if (firstField) {
    const input = {
      displayName: nameInput,
      username: usernameInput,
      email: emailInput,
      password: passwordInput,
      confirmPassword: confirmInput,
    }[firstField];
    input.focus();
  }
}

function showAlert(message: string): void {
  alertBox.textContent = message;
  alertBox.hidden = false;
}

function updateProgress(current: number, formVisible = true): void {
  for (const panel of panels) {
    panel.hidden = !formVisible || Number(panel.dataset.registerPanel) !== current;
  }
  for (const indicator of indicators) {
    const index = Number(indicator.dataset.registerStepIndicator);
    const dot = indicator.querySelector<HTMLElement>('.setup-step-dot');
    indicator.classList.toggle('is-complete', index < current);
    indicator.classList.toggle('is-current', index === current);
    if (index === current) indicator.setAttribute('aria-current', 'step');
    else indicator.removeAttribute('aria-current');
    if (dot) dot.textContent = index < current ? '✓' : String(index);
  }
  for (const bar of mobileBars) {
    const index = Number(bar.dataset.registerBar);
    bar.classList.toggle('is-done', index < current);
    bar.classList.toggle('is-current', index === current);
  }
  mobileStep.textContent = `Step ${current} of 3`;
}

function focusHeading(container: HTMLElement): void {
  const heading = container.querySelector<HTMLElement>('h1');
  if (heading) window.setTimeout(() => heading.focus(), 0);
}

function goToStep(next: number): void {
  step = next;
  clearErrors();
  updateProgress(step);
  backButton.hidden = step === 1 || busy;
  nextLabel.textContent = step === 2 ? 'Create account' : 'Continue';
  submitHelp.textContent =
    step === 2
      ? 'Creating the account saves it as pending. An administrator must approve it before sign-in works.'
      : 'Nothing is created until the final step. You can go back before then.';
  focusHeading(form);
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value = (await response.json()) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface RegistrationRequestPayload extends RegistrationInput {
  passkey?: { flowId: string; credential: PasskeyRegistrationResponseJSON; name: string };
}

async function registerRequest(
  payload: RegistrationRequestPayload,
): Promise<{ recoveryCodes: string[]; passkey: boolean }> {
  let response: Response;
  try {
    response = await fetch('/api/registration', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new RegistrationApiError(
      0,
      'We couldn’t confirm whether the registration was saved. Try signing in before submitting again.',
    );
  }
  const body = await readJson(response);
  if (!response.ok) {
    const fields =
      body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields)
        ? (body.fields as Record<string, string>)
        : undefined;
    throw new RegistrationApiError(
      response.status,
      typeof body.error === 'string' ? body.error : 'The registration could not be saved.',
      typeof body.code === 'string' ? body.code : undefined,
      fields,
    );
  }
  const codes = Array.isArray(body.recoveryCodes)
    ? body.recoveryCodes.filter((code): code is string => typeof code === 'string')
    : [];
  if (codes.length === 0) {
    throw new RegistrationApiError(
      0,
      'The registration was saved, but the recovery codes did not arrive. Sign in after approval and generate a new set in My Account.',
    );
  }
  return { recoveryCodes: codes, passkey: body.passkey === true };
}

async function checkRegistration(): Promise<void> {
  setView('loading');
  try {
    const response = await fetch('/api/registration/status', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const body = await readJson(response);
    if (!response.ok) throw new Error('status failed');
    if (body.enabled === true) {
      goToStep(1);
      setView('form');
    } else {
      setView('closed');
    }
  } catch {
    setView('offline');
  }
}

function showRecovery(codes: string[], hasPasskey = false): void {
  recoveryCodes = codes;
  recoveryPasskeyNote.hidden = !hasPasskey;
  codeList.replaceChildren(
    ...codes.map((code) => {
      const item = document.createElement('li');
      item.textContent = code;
      return item;
    }),
  );
  savedCheck.checked = false;
  finishButton.disabled = true;
  copyStatus.textContent = '';
  passwordInput.value = '';
  confirmInput.value = '';
  updateProgress(3, false);
  setView('recovery');
  focusHeading(recoveryView);
}

function showComplete(): void {
  if (!savedCheck.checked || !account) return;
  // The person has finished; a later refresh must not resurrect the codes.
  clearRegistrationResume();
  recoveryCodes = [];
  codeList.replaceChildren();
  completeName.textContent = account.displayName;
  completeUsername.textContent = `@${account.username}`;
  setView('complete');
  focusHeading(completeView);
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
      'Passkey ready. It will sign you in after an administrator approves the account.';
  } else {
    passkeyStatus.textContent = '';
  }
}

function clearStagedPasskey(): void {
  stagedPasskey = undefined;
  setPasskeyError();
  renderStagedPasskey();
}

async function addRegistrationPasskey(): Promise<void> {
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
      response = await fetch('/api/registration/passkey/options', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: usernameInput.value.trim(),
          displayName: nameInput.value.trim(),
        }),
      });
    } catch {
      throw new RegistrationApiError(0, 'We couldn’t reach the server to start the passkey.');
    }
    const body = await readJson(response);
    if (!response.ok) {
      if (body.code === 'registration_closed') {
        setView('closed');
        return;
      }
      throw new RegistrationApiError(
        response.status,
        typeof body.error === 'string' ? body.error : 'The passkey could not be started.',
        typeof body.code === 'string' ? body.code : undefined,
      );
    }
    const flowId = typeof body.flowId === 'string' ? body.flowId : '';
    const options =
      body.options && typeof body.options === 'object' && !Array.isArray(body.options)
        ? (body.options as PasskeyCreationOptions)
        : undefined;
    if (!flowId || !options) {
      throw new RegistrationApiError(0, 'The passkey could not be started.');
    }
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
      error instanceof RegistrationApiError
        ? error.message
        : passkeyErrorMessage(error, 'The passkey could not be added.'),
    );
  } finally {
    passkeyBusy = false;
    passkeyAddButton.disabled = Boolean(stagedPasskey);
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  clearErrors();
  if (step === 1) {
    const result = validateRegistrationAccount({
      displayName: nameInput.value,
      username: usernameInput.value,
      email: emailInput.value,
    });
    if (!result.ok) {
      showErrors(result.errors);
      return;
    }
    account = result.value;
    nameInput.value = result.value.displayName;
    usernameInput.value = result.value.username;
    emailInput.value = result.value.email ?? '';
    goToStep(2);
    return;
  }

  const result = validateRegistration({
    displayName: nameInput.value,
    username: usernameInput.value,
    email: emailInput.value,
    password: passwordInput.value,
  });
  if (!result.ok) {
    showErrors(result.errors);
    return;
  }
  if (passwordInput.value !== confirmInput.value) {
    showErrors({ confirmPassword: 'The passwords do not match.' });
    return;
  }
  account = {
    displayName: result.value.displayName,
    username: result.value.username,
    email: result.value.email,
  };
  setBusy(true);
  void (async () => {
    try {
      const body = await registerRequest({
        ...result.value,
        ...(stagedPasskey ? { passkey: stagedPasskey } : {}),
      });
      stagedPasskey = undefined;
      saveRegistrationResume(body.recoveryCodes, body.passkey);
      setView('recovery');
      showRecovery(body.recoveryCodes, body.passkey);
    } catch (error) {
      if (error instanceof RegistrationApiError) {
        if (error.code === 'registration_closed') {
          setView('closed');
          return;
        }
        if (
          error.code === 'registration_passkey_invalid' ||
          error.code === 'passkey_conflict'
        ) {
          clearStagedPasskey();
        }
        if (error.fields) {
          const hasAccountField = Object.keys(error.fields).some(
            (key) => key !== 'password' && key !== 'confirmPassword',
          );
          if (hasAccountField && step === 2) {
            step = 1;
            updateProgress(step);
            backButton.hidden = true;
            nextLabel.textContent = 'Continue';
            submitHelp.textContent =
              'Nothing is created until the final step. You can go back before then.';
          }
          showErrors(error.fields);
        }
        showAlert(error.message);
        if (error.code === 'username_unavailable') usernameInput.focus();
      } else {
        showAlert('The registration could not be saved. Try again.');
      }
    } finally {
      setBusy(false);
    }
  })();
});

backButton.addEventListener('click', () => goToStep(1));
retryButton.addEventListener('click', () => void checkRegistration());
savedCheck.addEventListener('change', () => {
  finishButton.disabled = !savedCheck.checked || recoveryCodes.length === 0;
});
finishButton.addEventListener('click', () => showComplete());
passkeyAddButton.addEventListener('click', () => void addRegistrationPasskey());
passkeyRemoveButton.addEventListener('click', () => {
  if (passkeyBusy || busy) return;
  clearStagedPasskey();
  passkeyStatus.textContent = 'Passkey removed. You can add another or continue without one.';
});
copyButton.addEventListener('click', () => {
  const text = recoveryCodes.join('\n');
  if (!text) return;
  void navigator.clipboard.writeText(text).then(
    () => {
      copyStatus.textContent = 'Copied.';
    },
    () => {
      copyStatus.textContent = 'Copy failed. Select the codes and copy them manually.';
    },
  );
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-register-reveal]')) {
  button.addEventListener('click', () => {
    const input = byId<HTMLInputElement>(button.dataset.registerReveal ?? '');
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    button.textContent = reveal ? 'Hide' : 'Show';
  });
}

for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="/login"]')) {
  link.addEventListener('click', () => clearRegistrationResume());
}

passkeySection.hidden = !passkeysSupported();
renderStagedPasskey();

// A refresh during step 3 restores the codes for this tab; otherwise start normally.
if (!resumeRegistration()) void checkRegistration();
