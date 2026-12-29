import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  LAYOUT_STORAGE_KEY,
  parseLayoutPreference,
  resolveLayout,
  type LayoutMode,
  type LayoutPreference,
} from '../src/shared/layout.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bootScript = fs.readFileSync(path.join(repoRoot, 'public', 'layout-boot.js'), 'utf8');

interface ViewportCase {
  name: string;
  width: number;
  height: number;
  touch: boolean;
  expected: LayoutMode;
}

const MATRIX: ViewportCase[] = [
  { name: 'iPhone portrait', width: 393, height: 852, touch: true, expected: 'phone' },
  { name: 'iPhone landscape', width: 852, height: 393, touch: true, expected: 'phone' },
  { name: 'small Android portrait', width: 360, height: 800, touch: true, expected: 'phone' },
  { name: 'small Android landscape', width: 800, height: 360, touch: true, expected: 'phone' },
  { name: 'iPad portrait', width: 820, height: 1180, touch: true, expected: 'tablet' },
  { name: 'iPad landscape', width: 1180, height: 820, touch: true, expected: 'tablet' },
  { name: 'iPad Air 3 portrait', width: 834, height: 1112, touch: true, expected: 'tablet' },
  { name: 'iPad Air 3 landscape', width: 1112, height: 834, touch: true, expected: 'tablet' },
  { name: '13-inch iPad Pro portrait', width: 1032, height: 1376, touch: true, expected: 'tablet' },
  { name: '13-inch iPad Pro landscape', width: 1376, height: 1032, touch: true, expected: 'tablet' },
  { name: 'Android tablet portrait', width: 800, height: 1280, touch: true, expected: 'tablet' },
  { name: 'large Android tablet landscape', width: 1600, height: 2560, touch: true, expected: 'desktop' },
  { name: 'iPad Split View 13-inch half', width: 688, height: 1032, touch: true, expected: 'tablet' },
  { name: 'iPad Split View third', width: 320, height: 1180, touch: true, expected: 'phone' },
  { name: 'narrow desktop window', width: 700, height: 900, touch: false, expected: 'phone' },
  { name: 'short desktop window', width: 1000, height: 480, touch: false, expected: 'phone' },
  { name: 'desktop', width: 1440, height: 900, touch: false, expected: 'desktop' },
  { name: 'wide touch laptop', width: 1920, height: 1200, touch: true, expected: 'desktop' },
  { name: 'touch laptop at the long-side edge', width: 1400, height: 900, touch: true, expected: 'tablet' },
  { name: 'touch laptop just over the long-side edge', width: 1401, height: 900, touch: true, expected: 'desktop' },
];

function runBoot(
  width: number,
  height: number,
  touch: boolean,
  preference: string | null = null,
): { layout: string | null; preference: string | null } {
  const attributes = new Map<string, string>();
  const storage = new Map<string, string>();
  if (preference !== null) storage.set(LAYOUT_STORAGE_KEY, preference);
  const root = {
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
  };
  const context = {
    window: {
      innerWidth: width,
      innerHeight: height,
      matchMedia: () => ({ matches: false }),
      localStorage: {
        getItem(key: string) {
          return storage.has(key) ? (storage.get(key) ?? null) : null;
        },
      },
    },
    navigator: { maxTouchPoints: touch ? 5 : 0 },
    document: { documentElement: root },
    isFinite,
    Math,
  };
  vm.runInNewContext(bootScript, context, { filename: 'layout-boot.js' });
  return {
    layout: attributes.get('data-layout') ?? null,
    preference: attributes.get('data-layout-preference') ?? null,
  };
}

test('layout resolver covers the supported viewport matrix', () => {
  for (const entry of MATRIX) {
    assert.equal(
      resolveLayout({ width: entry.width, height: entry.height, touch: entry.touch }),
      entry.expected,
      entry.name,
    );
  }
});

test('the boot script and the typed resolver agree for every viewport', () => {
  for (const entry of MATRIX) {
    const booted = runBoot(entry.width, entry.height, entry.touch);
    assert.equal(booted.layout, entry.expected, `${entry.name} (boot)`);
    assert.equal(
      booted.layout,
      resolveLayout({ width: entry.width, height: entry.height, touch: entry.touch }),
      `${entry.name} (parity)`,
    );
  }
});

test('a stored preference overrides automatic selection and malformed values reset it', () => {
  for (const preference of ['phone', 'tablet', 'desktop'] as const) {
    const booted = runBoot(1440, 900, false, preference);
    assert.equal(booted.layout, preference);
    assert.equal(booted.preference, preference);
  }
  const invalid = runBoot(1440, 900, false, 'toaster');
  assert.equal(invalid.layout, 'desktop');
  assert.equal(invalid.preference, 'auto');
  assert.equal(parseLayoutPreference('phone'), 'phone');
  assert.equal(parseLayoutPreference('auto'), 'auto');
  assert.equal(parseLayoutPreference(null), 'auto');
  assert.equal(parseLayoutPreference(''), 'auto');
});

test('every viewport preference round-trips through the shared parser', () => {
  for (const preference of ['auto', 'phone', 'tablet', 'desktop'] as LayoutPreference[]) {
    assert.equal(parseLayoutPreference(preference), preference);
  }
});
