import {
  LAYOUT_STORAGE_KEY,
  parseLayoutPreference,
  resolveLayout,
  type LayoutMode,
  type LayoutPreference,
} from '../shared/layout.js';

/**
 * DOM wiring for the Aperture layout. The boot script sets the first attribute;
 * this module owns the preference, keeps the attribute current after load and
 * exposes the visualViewport measurements the phone shell uses above the
 * keyboard.
 */

export interface LayoutController {
  /** The layout currently applied to <html>. */
  getMode(): LayoutMode;
  /** The stored per-browser preference, including 'auto'. */
  getPreference(): LayoutPreference;
  /** Store a preference and apply it immediately. */
  setPreference(preference: LayoutPreference): void;
  /** Re-evaluate the automatic layout now, ignoring the keyboard guard. */
  refresh(): void;
  /** Subscribe to applied layout changes; returns an unsubscribe function. */
  subscribe(listener: (mode: LayoutMode, preference: LayoutPreference) => void): () => void;
  /** Stop listening (used by tests or when the client signs out). */
  dispose(): void;
}

function isEditableElement(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  const tag = element.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** The keyboard guard: an editable focus or a visibly shortened visual viewport. */
function keyboardInProgress(): boolean {
  if (isEditableElement(document.activeElement)) return true;
  const viewport = window.visualViewport;
  if (!viewport) return false;
  return viewport.height < window.innerHeight - 120;
}

function detectTouch(): boolean {
  if ((navigator.maxTouchPoints ?? 0) > 0) return true;
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

function readPreference(): LayoutPreference {
  try {
    return parseLayoutPreference(window.localStorage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

function writePreference(preference: LayoutPreference): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, preference);
  } catch {
    // Storage may be unavailable; the preference still applies to this page.
  }
}

function currentViewport(): { width: number; height: number; touch: boolean } {
  return { width: window.innerWidth, height: window.innerHeight, touch: detectTouch() };
}

export function initLayout(): LayoutController {
  const root = document.documentElement;
  let preference = readPreference();
  let mode: LayoutMode =
    preference === 'auto' ? resolveLayout(currentViewport()) : preference;
  const listeners = new Set<(mode: LayoutMode, preference: LayoutPreference) => void>();
  let resizeFrame = 0;
  let orientationTimer = 0;
  let disposed = false;

  function apply(nextMode: LayoutMode, notify: boolean): void {
    const changed = nextMode !== mode;
    mode = nextMode;
    root.dataset.layout = mode;
    root.dataset.layoutPreference = preference;
    if (!changed || !notify) return;
    for (const listener of listeners) listener(mode, preference);
  }

  function compute(): LayoutMode {
    return preference === 'auto' ? resolveLayout(currentViewport()) : preference;
  }

  function refresh(): void {
    if (disposed) return;
    apply(compute(), true);
  }

  function recomputeFromViewport(): void {
    if (disposed || preference !== 'auto') return;
    apply(compute(), true);
  }

  function guardedRecompute(): void {
    if (disposed || preference !== 'auto' || keyboardInProgress()) return;
    apply(compute(), true);
  }

  function syncVisualViewport(): void {
    const viewport = window.visualViewport;
    if (!viewport) return;
    root.style.setProperty('--ap-vv-height', `${Math.round(viewport.height)}px`);
    root.style.setProperty('--ap-vv-top', `${Math.round(viewport.offsetTop)}px`);
  }

  function onResize(): void {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      guardedRecompute();
    });
  }

  function onOrientationChange(): void {
    if (orientationTimer) window.clearTimeout(orientationTimer);
    // Safari reports the new dimensions a beat after the orientation event.
    orientationTimer = window.setTimeout(() => {
      orientationTimer = 0;
      recomputeFromViewport();
    }, 200);
  }

  function onFocusOut(): void {
    window.setTimeout(guardedRecompute, 160);
  }

  function onStorage(event: StorageEvent): void {
    if (event.key !== LAYOUT_STORAGE_KEY) return;
    preference = parseLayoutPreference(event.newValue);
    apply(compute(), true);
  }

  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onOrientationChange);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('storage', onStorage);
  window.visualViewport?.addEventListener('resize', syncVisualViewport);
  window.visualViewport?.addEventListener('scroll', syncVisualViewport);
  syncVisualViewport();

  const controller: LayoutController = {
    getMode: () => mode,
    getPreference: () => preference,
    setPreference(next) {
      const nextPreference = parseLayoutPreference(next);
      preference = nextPreference;
      writePreference(nextPreference);
      apply(compute(), true);
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      if (orientationTimer) window.clearTimeout(orientationTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrientationChange);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('storage', onStorage);
      window.visualViewport?.removeEventListener('resize', syncVisualViewport);
      window.visualViewport?.removeEventListener('scroll', syncVisualViewport);
      listeners.clear();
    },
  };

  // The boot script already set the attribute before paint. Re-apply the value the
  // client resolved so a stale boot decision can never disagree with the client.
  apply(mode, false);
  return controller;
}
