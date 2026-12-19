import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontDir = path.join(root, 'public', 'fonts');
const sourceFont = path.join(
  root,
  'node_modules',
  '@fontsource-variable',
  'inter',
  'files',
  'inter-latin-wght-normal.woff2',
);
const sourceLicense = path.join(root, 'node_modules', '@fontsource-variable', 'inter', 'LICENSE');

fs.mkdirSync(fontDir, { recursive: true });
const workflowDir = path.join(root, 'dist', 'image-playground', 'workflows');
fs.mkdirSync(workflowDir, { recursive: true });
fs.copyFileSync(
  path.join(root, 'src', 'image-playground', 'workflows', 'realvisxl-v5-1024.json'),
  path.join(workflowDir, 'realvisxl-v5-1024.json'),
);
if (!fs.existsSync(sourceFont)) {
  throw new Error(`Inter font not found at ${sourceFont}; run npm install first`);
}
fs.copyFileSync(sourceFont, path.join(fontDir, 'inter-latin-wght-normal.woff2'));
if (fs.existsSync(sourceLicense)) {
  fs.copyFileSync(sourceLicense, path.join(fontDir, 'INTER-LICENSE.txt'));
}
console.log(`assets: copied Inter to ${path.relative(root, fontDir)}`);
