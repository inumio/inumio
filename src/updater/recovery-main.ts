import { inspectUpdater, resolveUpdaterRecovery, type RecoveryInspection } from './recovery.js';

interface Args {
  command: 'inspect' | 'resolve';
  jobId?: string;
  configFile: string;
  json: boolean;
  confirm: boolean;
  controllerService?: string;
  operator?: string;
  help: boolean;
}

function parse(argv: string[]): Args {
  const args: Args = {
    command: 'inspect',
    configFile: '/etc/inumio/inumio-updater.json',
    json: false,
    confirm: false,
    help: false,
  };
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg === '--json') {
      args.json = true;
      continue;
    }
    if (arg === '--confirm') {
      args.confirm = true;
      continue;
    }
    const value = argv[index + 1];
    if (arg.startsWith('--')) {
      if (value === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      if (arg === '--config') args.configFile = value;
      else if (arg === '--controller-service') args.controllerService = value;
      else if (arg === '--operator') args.operator = value;
      else throw new Error(`unknown option: ${arg}`);
      continue;
    }
    positional.push(arg);
  }
  if (args.help) return args;
  if (positional.length === 0) args.command = 'inspect';
  else if (positional[0] === 'inspect' && positional.length === 1) args.command = 'inspect';
  else if (positional[0] === 'resolve' && positional.length === 2) {
    args.command = 'resolve';
    args.jobId = positional[1];
  } else {
    throw new Error('usage: recovery [--config <file>] inspect | resolve <job-id> [--confirm]');
  }
  if (args.command === 'resolve' && !args.jobId) throw new Error('resolve needs a job id');
  return args;
}

function versionOf(report: RecoveryInspection): string {
  return report.current ? `${report.current.release.manifest.version} (${report.current.release.manifest.releaseId})` : report.currentError ?? 'unavailable';
}

function printInspection(report: RecoveryInspection): void {
  console.log(`Inumio updater inspection for ${report.instance}`);
  console.log(`config:      ${report.configFile}`);
  console.log(`current:     ${versionOf(report)}`);
  console.log(`service:     ${report.service}${report.serviceDetail ? ` (${report.serviceDetail})` : ''}`);
  console.log(`health:      ${report.health.ok ? `ok version ${report.health.version ?? '?'}` : `not healthy${report.health.error ? `: ${report.health.error}` : ` (HTTP ${report.health.status ?? '?'})`}`}`);
  console.log(`gate:        ${report.gate ? 'PRESENT (traffic is still held)' : 'absent'}`);
  console.log(`controller:  ${report.controller ? `${report.controller.activeJob ? `job ${report.controller.activeJob.id} active` : 'idle'}` : 'unavailable or not running'}`);
  if (report.jobProblems.length > 0) {
    console.log('job record problems:');
    for (const problem of report.jobProblems) console.log(`  ${problem}`);
  }
  console.log('jobs:');
  if (report.jobs.length === 0) console.log('  (none)');
  for (const job of report.jobs) {
    console.log(`  ${job.id} ${job.kind ?? 'update'} ${job.state}${job.recoveryRequired ? ' RECOVERY REQUIRED' : ''}${job.recoveredAt ? ` recovered ${job.recoveredAt}` : ''} ${job.fromVersion ?? '?'} -> ${job.toVersion ?? '?'}${job.stage ? ` at ${job.stage}` : ''}`);
    if (job.message) console.log(`    ${job.message}`);
  }
  if (report.recoveryJob) {
    console.log(`Recovery required for job ${report.recoveryJob.id}. Verify the current release and data on the host, then run:`);
    console.log(`  recovery --config ${report.configFile} resolve ${report.recoveryJob.id} --confirm`);
  }
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(`Inumio updater host recovery

Usage:
  updater-recovery [--config <file>] inspect
  updater-recovery [--config <file>] resolve <job-id> --confirm

Options:
  --config <file>            controller configuration (default /etc/inumio/inumio-updater.json)
  --controller-service <nm>  controller unit (default <instance>-updater.service)
  --operator <name>          record this operator name
  --json                     print machine-readable output
  --confirm                  required for resolve

This command never accepts or creates a release key. It requires root, reads the
controller's protected job records, verifies the signed current release, starts the
application if needed, validates its health/version, releases the update gate and then
restarts the controller so the resolved record is reloaded. It refuses if the controller
still has an active job or the current release is not verified.`);
    return;
  }
  if (typeof process.geteuid === 'function' && process.geteuid() !== 0) {
    throw new Error('updater recovery must run as root');
  }
  const common = {
    configFile: args.configFile,
    ...(args.controllerService ? { controllerService: args.controllerService } : {}),
    ...(args.operator ? { operator: args.operator } : {}),
  };
  if (args.command === 'inspect') {
    const report = await inspectUpdater(common);
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else printInspection(report);
    if (report.recoveryJob) process.exitCode = 2;
    return;
  }
  const result = await resolveUpdaterRecovery({ ...common, jobId: args.jobId!, confirm: args.confirm });
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Recovered ${result.job.id} on ${result.current.release.manifest.version} (${result.current.release.manifest.releaseId}).`);
    console.log(`gate was ${result.gateWasPresent ? 'present' : 'absent'}; current gate is ${result.gateWasPresent ? 'released' : 'absent'}.`);
    for (const action of result.actions) console.log(`- ${action}`);
    console.log('Inspect the job list again before starting another update.');
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
