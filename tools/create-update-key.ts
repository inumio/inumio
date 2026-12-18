import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keyIdForPublicKey } from '../src/updater/signing.js';

interface Args {
  role?: 'release' | 'feed';
  out?: string;
  trustOut?: string;
  help: boolean;
}

function parse(argv: string[]): Args {
  const args: Args = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    index += 1;
    if (arg === '--role') {
      if (value !== 'release' && value !== 'feed') throw new Error('--role must be release or feed');
      args.role = value;
    } else if (arg === '--out') args.out = path.resolve(value);
    else if (arg === '--trust-out') args.trustOut = path.resolve(value);
    else throw new Error(`unknown option: ${arg}`);
  }
  return args;
}

function writeNew(file: string, value: unknown, mode: number): void {
  const target = path.resolve(file);
  const parent = path.dirname(target);
  const stats = fs.lstatSync(parent);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('the output directory is not safe');
  const temporary = path.join(parent, `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode, flag: 'wx' });
    fs.chmodSync(temporary, mode);
    if (fs.existsSync(target)) throw new Error(`refusing to overwrite ${target}`);
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function main(): void {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(`Create an offline Ed25519 updater signing key.

Usage: npm run update:keygen -- --role <release|feed> --out <key.json> [--trust-out <trust.json>]

The key file is owner-only and contains a private key. Keep release keys offline; keep the
feed key separate from the release manifest. The optional trust output contains only the
public key and can be merged into the installation's update trust. Never commit a key file.`);
    return;
  }
  if (!args.role) throw new Error('--role is required');
  if (!args.out) throw new Error('--out is required');
  const pair = crypto.generateKeyPairSync('ed25519');
  const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const keyId = keyIdForPublicKey(pair.publicKey);
  const key = {
    formatVersion: 1,
    role: args.role,
    keyId,
    privateKey,
    publicKey,
    createdAt: new Date().toISOString(),
  };
  writeNew(args.out, key, 0o600);
  if (args.trustOut) {
    writeNew(args.trustOut, {
      formatVersion: 1,
      keys: [{ keyId, role: args.role, publicKey }],
    }, 0o644);
  }
  console.log(`key:    ${args.out}`);
  console.log(`role:   ${args.role}`);
  console.log(`keyId:  ${keyId}`);
  if (args.trustOut) console.log(`trust:  ${args.trustOut}`);
  console.log('Keep the private key owner-only and outside version control.');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
