import fs from 'node:fs';
import { bootstrapUpdater } from './bootstrap.js';

interface Args {
  instance: string;
  trust?: string;
  feedUrl?: string;
  assetOrigins: string[];
  healthBaseUrl?: string;
  currentLink?: string;
  releasesDir?: string;
  sourceRelease?: string;
  dryRun: boolean;
  help: boolean;
}

function parse(argv: string[]): Args {
  const args: Args = { instance: 'inumio', assetOrigins: [], dryRun: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    const value = argv[index + 1];
    if (!arg.startsWith('--') || value === undefined) throw new Error(`unknown or incomplete option: ${arg}`);
    index += 1;
    switch (arg) {
      case '--instance':
        args.instance = value;
        break;
      case '--trust':
        args.trust = value;
        break;
      case '--feed':
        args.feedUrl = value;
        break;
      case '--asset-origin':
        args.assetOrigins.push(...value.split(',').map((item) => item.trim()).filter(Boolean));
        break;
      case '--health-url':
        args.healthBaseUrl = value;
        break;
      case '--current-link':
        args.currentLink = value;
        break;
      case '--releases-dir':
        args.releasesDir = value;
        break;
      case '--source-release':
        args.sourceRelease = value;
        break;
      default:
        throw new Error(`unknown option: ${arg}`);
    }
  }
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(args.instance)) throw new Error('--instance is not a valid systemd instance name');
  if (!args.help && !args.trust) throw new Error('--trust <file> is required');
  return args;
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(`Inumio updater bootstrap (root only)

Usage:
  /opt/inumio/current/runtime/node /opt/inumio/current/dist/updater/bootstrap-main.js \\
    --trust <update-trust.json> [options]

Options:
  --instance <name>         systemd instance (default: inumio)
  --trust <file>            trust roots to install
  --feed <url>              HTTPS update feed (requires a feed key in the trust file)
  --asset-origin <origin>   additional HTTPS package origin; repeatable
  --health-url <origin>     direct application health origin (default http://127.0.0.1:<port>)
  --current-link <path>     stable release link when it cannot be inferred
  --releases-dir <path>     release store when it cannot be inferred
  --source-release <path>   signed release tree to install as the current release
  --dry-run                 validate and print the plan; change nothing
  --help

The installed current release must already have a signed inumio-release.json whose
release key is in the supplied trust file. This command never creates or accepts a
release signing key, and it does not change chat data.`);
    return;
  }
  if (typeof process.geteuid === 'function' && process.geteuid() !== 0) {
    throw new Error('the updater bootstrap must run as root');
  }
  if (!fs.existsSync('/run/systemd/system')) {
    throw new Error('the updater bootstrap supports systemd hosts only');
  }
  const manifestFile = `/etc/inumio/${args.instance}.json`;
  const report = await bootstrapUpdater({
    manifestFile,
    trustSource: args.trust!,
    ...(args.feedUrl ? { feedUrl: args.feedUrl } : {}),
    ...(args.assetOrigins.length > 0 ? { assetOrigins: args.assetOrigins } : {}),
    ...(args.healthBaseUrl ? { healthBaseUrl: args.healthBaseUrl } : {}),
    ...(args.currentLink ? { currentLink: args.currentLink } : {}),
    ...(args.releasesDir ? { releasesDir: args.releasesDir } : {}),
    ...(args.sourceRelease ? { sourceRelease: args.sourceRelease } : {}),
    dryRun: args.dryRun,
  });
  const mode = report.dryRun ? 'PLAN' : 'DONE';
  console.log(`${mode} updater bootstrap for ${report.instance}`);
  console.log(`release:     ${report.releaseId} (${report.version})`);
  console.log(`source:      ${report.sourceRelease}`);
  console.log(`installed:   ${report.releaseDir}`);
  console.log(`current:     ${report.currentLink}`);
  console.log(`controller:  ${report.controllerService}`);
  console.log(`config:      ${report.controllerConfigFile}`);
  console.log(`trust:       ${report.trustFile}`);
  console.log(`socket:      ${report.socketPath}`);
  console.log(`staging:     ${report.stagingDir}`);
  if (report.backupDir) console.log(`backup:      ${report.backupDir}`);
  console.log(`commands:    ${report.commands.map((command) => `systemctl ${command.join(' ')}`).join('; ')}`);
  if (report.dryRun) console.log('No file, service or link was changed.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
