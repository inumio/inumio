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
// The bundled ComfyUI graphs are read at runtime, so every template file must ship with
// the build. A missing or empty folder would only show up as a failed generation.
const templateSourceDir = path.join(root, 'src', 'image-playground', 'templates');
const templateDir = path.join(root, 'dist', 'image-playground', 'templates');
fs.mkdirSync(templateDir, { recursive: true });
const templates = fs
  .readdirSync(templateSourceDir)
  .filter((name) => name.endsWith('.json'))
  .sort();
if (templates.length === 0) {
  throw new Error(`no image workflow templates found in ${path.relative(root, templateSourceDir)}`);
}
for (const name of templates) {
  fs.copyFileSync(path.join(templateSourceDir, name), path.join(templateDir, name));
}
console.log(`assets: copied ${templates.length} image workflow template(s)`);
if (!fs.existsSync(sourceFont)) {
  throw new Error(`Inter font not found at ${sourceFont}; run npm install first`);
}
fs.copyFileSync(sourceFont, path.join(fontDir, 'inter-latin-wght-normal.woff2'));
if (fs.existsSync(sourceLicense)) {
  fs.copyFileSync(sourceLicense, path.join(fontDir, 'INTER-LICENSE.txt'));
}
console.log(`assets: copied Inter to ${path.relative(root, fontDir)}`);
