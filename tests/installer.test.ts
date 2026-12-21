import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  INSTALLER_USAGE,
  InstallerError,
  isManagedContent,
  manifestFor,
  manifestsAgree,
  parseInstallerArgs,
  resolveInstallPlan,
  setupLinkFor,
  type InstallerContext,
} from '../src/installer/plan.js';
import { prepareSetupDatabase } from '../src/installer/database.js';
import { openDatabase } from '../src/server/db.js';
import { repoRoot } from '../src/server/config.js';

const migrations = path.join(repoRoot, 'migrations');

function context(overrides: Partial<InstallerContext> = {}): InstallerContext {
  return {
    uid: 1000,
    home: '/home/tester',
    xdgConfigHome: undefined,
    xdgDataHome: undefined,
    currentUser: 'tester',
    appDir: '/srv/inumio',
    nodePath: '/usr/bin/node',
    nodeVersion: '22.23.2',
    lanAddresses: ['192.0.2.10'],
    ...overrides,
  };
}

function userPlan(argv: string[] = [], overrides: Partial<InstallerContext> = {}) {
  const ctx = context(overrides);
  return resolveInstallPlan(parseInstallerArgs(argv, ctx.uid), ctx);
}

function rootPlan(argv: string[] = [], overrides: Partial<InstallerContext> = {}) {
  const ctx = context({
    uid: 0,
    home: '/root',
    currentUser: 'root',
    appDir: '/opt/inumio',
    ...overrides,
  });
  return resolveInstallPlan(parseInstallerArgs(argv, ctx.uid), ctx);
}

function updateReleaseFixture(signed = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updates-'));
  fs.mkdirSync(path.join(dir, 'updates'));
  fs.mkdirSync(path.join(dir, 'runtime'));
  fs.mkdirSync(path.join(dir, 'dist', 'updater'), { recursive: true });
  if (signed) fs.writeFileSync(path.join(dir, 'inumio-release.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'updates', 'update-trust.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'dist', 'updater', 'bootstrap-main.js'), '//\n');
  fs.writeFileSync(path.join(dir, 'runtime', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(dir, 'runtime', 'node'), 0o755);
  return dir;
}

function updatePromptRunner(releaseDir: string): string {
  const runner = path.join(releaseDir, 'run-updates-prompt.sh');
  const text = [
    'set -euo pipefail',
    '. "$1"',
    'release_dir="$2"',
    'shift 2',
    'updates_prompt "$release_dir" "$@"',
    'printf \'ENABLED:%s\\n\' "$UPDATES_ENABLED"',
    'printf \'AVAILABLE:%s\\n\' "$UPDATES_AVAILABLE"',
    'printf \'ARGS:%s\\n\' "${UPDATE_ARGS[*]}"',
  ].join('\n');
  fs.writeFileSync(runner, text);
  return runner;
}

test('parseInstallerArgs selects safe defaults and rejects contradictions', () => {
  const user = parseInstallerArgs([], 1000);
  assert.equal(user.action, 'install');
  assert.equal(user.mode, 'user');
  assert.equal(user.instance, 'inumio');
  assert.equal(user.host, '127.0.0.1');
  assert.equal(user.port, 3300);
  assert.equal(user.allowHttp, false);
  assert.equal(user.lan, false);

  const root = parseInstallerArgs([], 0);
  assert.equal(root.mode, 'system');

  assert.throws(() => parseInstallerArgs(['--mode', 'user'], 0), /must not be run as root/);
  assert.throws(() => parseInstallerArgs(['--mode', 'system'], 1000), /must be run as root/);
  assert.throws(() => parseInstallerArgs(['--port', '0'], 1000), /1 to 65535/);
  assert.throws(() => parseInstallerArgs(['--instance', 'Bad Name'], 1000), /lowercase/);
  assert.throws(
    () => parseInstallerArgs(['--new-setup-link', '--url', 'https://chat.example.com'], 1000),
    /only accepts --instance and --mode/,
  );
  assert.equal(parseInstallerArgs(['--help'], 1000).action, 'help');
  assert.match(INSTALLER_USAGE, /never accepts a password/);

  const parsed = parseInstallerArgs(
    ['--instance=team', '--mode=user', '--port=4444', '--url=https://chat.example.com'],
    1000,
  );
  assert.equal(parsed.instance, 'team');
  assert.equal(parsed.mode, 'user');
  assert.equal(parsed.port, 4444);
  assert.equal(parsed.publicUrl, 'https://chat.example.com');
});


test('--max-heap caps the server heap in the environment file', () => {
  assert.equal(parseInstallerArgs([], 1000).maxHeapMb, undefined);
  assert.equal(parseInstallerArgs(['--max-heap', '768'], 1000).maxHeapMb, 768);
  assert.equal(parseInstallerArgs(['--max-heap=1536'], 1000).maxHeapMb, 1536);
  assert.throws(() => parseInstallerArgs(['--max-heap', '64'], 1000), /128 to 262144/);
  assert.throws(() => parseInstallerArgs(['--max-heap', 'abc'], 1000), /128 to 262144/);
  assert.throws(() => parseInstallerArgs(['--new-setup-link', '--max-heap', '768'], 1000), /only accepts/);
  assert.match(INSTALLER_USAGE, /--max-heap/);

  const plan = rootPlan(['--max-heap', '768']);
  assert.equal(plan.maxHeapMb, 768);
  assert.match(plan.environment, /NODE_OPTIONS="--max-old-space-size=768"/);
  assert.equal(rootPlan([]).environment.includes('NODE_OPTIONS'), false);

  const manifest = manifestFor(plan, { createdAt: 'x', updatedAt: 'x' });
  assert.equal(manifest.maxHeapMb, 768);
  assert.equal(manifestsAgree(manifest, plan), undefined);
  assert.match(manifestsAgree(manifest, rootPlan([])) ?? '', /maxHeapMb/);
  assert.match(manifestsAgree(manifestFor(rootPlan([]), { createdAt: 'x', updatedAt: 'x' }), plan) ?? '', /maxHeapMb/);
});

test('LAN mode binds IPv4 interfaces and uses the detected address for the public link', () => {
  assert.equal(rootPlan(['--lan']).host, '0.0.0.0');
  const plan = rootPlan(['--lan'], { lanAddresses: ['192.0.2.10', '198.51.100.20'] });
  assert.equal(plan.host, '0.0.0.0');
  assert.equal(plan.publicUrl, 'http://192.0.2.10:3300');
  assert.match(plan.environment, /HOST="0\.0\.0\.0"/);
  assert.match(plan.environment, /INUMIO_COOKIE_SECURE="0"/);

  assert.throws(() => rootPlan(['--lan', '--url', 'https://chat.example.com']), /cannot be combined/);
  assert.throws(() => rootPlan(['--lan', '--host', '0.0.0.0']), /cannot be combined/);
  assert.throws(() => rootPlan(['--lan', '--allow-http']), /cannot be combined/);
  assert.throws(() => rootPlan(['--lan'], { lanAddresses: [] }), /no LAN IPv4 address/);
  assert.throws(() => parseInstallerArgs(['--new-setup-link', '--lan'], 0), /only accepts/);
});

test('the network question refuses to guess when there is no terminal', () => {
  const helper = path.join(repoRoot, 'deploy', 'network-prompt.sh');
  const refused = spawnSync(
    'bash',
    ['-c', 'set -e; source "$1"; network_prompt; printf "args:%s\n" "${NETWORK_ARGS[*]}"', '--', helper],
    { encoding: 'utf8', input: '' },
  );
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /stdin is not a terminal/);
  assert.match(refused.stderr, /--lan/);

  const explicit = spawnSync(
    'bash',
    ['-c', 'source "$1"; network_prompt --lan; printf "args:%s\n" "${NETWORK_ARGS[*]}"', '--', helper],
    { encoding: 'utf8', input: '' },
  );
  assert.equal(explicit.status, 0);
  assert.equal(explicit.stdout, 'args:\n');
});


test('the network questions give the expected arguments at a terminal', (t) => {
  const helper = path.join(repoRoot, 'deploy', 'network-prompt.sh');
  const available = spawnSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' });
  if (available.status !== 0) {
    t.skip('script(1) is not available to allocate a pseudo-terminal');
    return;
  }
  const ask = (input: string): { status: number | null; output: string } => {
    const command = `set -e; . ${JSON.stringify(helper)}; network_prompt; printf 'ARGS:%s\\n' "\${NETWORK_ARGS[*]}"`;
    const result = spawnSync('script', ['-qec', command, '/dev/null'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input,
      timeout: 5000,
    });
    return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
  };

  const fqdn = ask('y\nchat.example.com\ny\n');
  assert.equal(fqdn.status, 0);
  assert.match(fqdn.output, /ARGS:--url https:\/\/chat\.example\.com\s*$/m);
  const remoteProxy = ask('y\nchat.example.com\nn\n');
  assert.equal(remoteProxy.status, 0);
  assert.match(remoteProxy.output, /ARGS:--url https:\/\/chat\.example\.com --host 0\.0\.0\.0/);
  const lan = ask('n\n\n');
  assert.equal(lan.status, 0);
  assert.match(lan.output, /ARGS:--lan/);
  const local = ask('n\nn\n');
  assert.equal(local.status, 0);
  assert.match(local.output, /ARGS:\s*$/m);
});

test('the live-update choice defaults on, accepts opt-out flags, and filters CLI arguments', (t) => {
  const dir = updateReleaseFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = updatePromptRunner(dir);
  const helper = path.join(repoRoot, 'deploy', 'network-prompt.sh');
  const run = (args: string[], input = '') =>
    spawnSync('bash', [runner, helper, dir, ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      input,
    });

  const unattended = run([]);
  assert.equal(unattended.status, 0);
  assert.match(unattended.stdout, /^ENABLED:1\r?$/m);
  assert.match(unattended.stdout, /^AVAILABLE:1\r?$/m);

  const disabled = run(['--disable-updates', '--url', 'https://chat.example.com']);
  assert.equal(disabled.status, 0);
  assert.match(disabled.stdout, /^ENABLED:0\r?$/m);
  assert.match(disabled.stdout, /^ARGS:--url https:\/\/chat\.example\.com\r?$/m);

  const enabled = run(['--enable-updates']);
  assert.equal(enabled.status, 0);
  assert.match(enabled.stdout, /^ENABLED:1\r?$/m);
  assert.match(enabled.stdout, /^ARGS:\r?$/m);

  const conflict = run(['--enable-updates', '--disable-updates']);
  assert.equal(conflict.status, 1);
  assert.match(`${conflict.stdout}${conflict.stderr}`, /cannot be combined/);

  const valued = run(['--enable-updates=yes']);
  assert.equal(valued.status, 1);
  assert.match(`${valued.stdout}${valued.stderr}`, /do not take a value/);
});

test('an unsigned release cannot enable live updates', (t) => {
  const dir = updateReleaseFixture(false);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = updatePromptRunner(dir);
  const helper = path.join(repoRoot, 'deploy', 'network-prompt.sh');
  const run = (args: string[]) =>
    spawnSync('bash', [runner, helper, dir, ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      input: '',
    });

  const unattended = run([]);
  assert.equal(unattended.status, 0);
  assert.match(unattended.stdout, /^ENABLED:0\r?$/m);
  assert.match(unattended.stdout, /^AVAILABLE:0\r?$/m);

  const requested = run(['--enable-updates']);
  assert.equal(requested.status, 1);
  assert.match(`${requested.stdout}${requested.stderr}`, /require a signed release/);
});

test('the live-update question defaults to yes at a terminal', (t) => {
  const available = spawnSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' });
  if (available.status !== 0) {
    t.skip('script(1) is not available to allocate a pseudo-terminal');
    return;
  }
  const dir = updateReleaseFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = updatePromptRunner(dir);
  const helper = path.join(repoRoot, 'deploy', 'network-prompt.sh');
  const ask = (input: string): { status: number | null; output: string } => {
    const command = `bash ${JSON.stringify(runner)} ${JSON.stringify(helper)} ${JSON.stringify(dir)}`;
    const result = spawnSync('script', ['-qec', command, '/dev/null'], {
      cwd: repoRoot,
      encoding: 'utf8',
      input,
      timeout: 5000,
    });
    return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
  };

  const accepted = ask('\n');
  assert.equal(accepted.status, 0);
  assert.match(accepted.output, /ENABLED:1\r?$/m);
  assert.match(accepted.output, /Enable live updates from signed releases\? \[Y\/n\]/);
  const refused = ask('n\n');
  assert.equal(refused.status, 0);
  assert.match(refused.output, /ENABLED:0\r?$/m);
});

test('the development install entry point requires a network choice without a terminal', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-install-network-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync(
    'bash',
    [path.join(repoRoot, 'deploy', 'install.sh'), '--mode', 'user', '--instance', 'inumio'],
    {
      encoding: 'utf8',
      input: '',
      env: {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: path.join(dir, 'config'),
        XDG_DATA_HOME: path.join(dir, 'data'),
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stdin is not a terminal/);
  assert.match(result.stderr, /--lan/);
});

test('the user plan stays inside the user and the installer never stores a password', () => {
  const plan = userPlan();
  assert.equal(plan.mode, 'user');
  assert.equal(plan.serviceUser, 'tester');
  assert.equal(plan.dataDir, '/home/tester/.local/share/inumio');
  assert.equal(plan.dbPath, '/home/tester/.local/share/inumio/inumio.sqlite');
  assert.equal(plan.uploadsDir, '/home/tester/.local/share/inumio/uploads');
  assert.equal(plan.envFile, '/home/tester/.config/inumio/inumio.env');
  assert.equal(plan.manifestFile, '/home/tester/.config/inumio/inumio.json');
  assert.equal(plan.unitFile, '/home/tester/.config/systemd/user/inumio.service');
  assert.equal(plan.publicUrl, 'http://127.0.0.1:3300');

  assert.match(plan.environment, /INUMIO_RESTART_MODE="exit"/);
  assert.match(plan.environment, /INUMIO_COOKIE_SECURE="0"/);
  assert.match(plan.environment, /DB_PATH="\/home\/tester\/\.local\/share\/inumio\/inumio\.sqlite"/);
  assert.doesNotMatch(plan.environment, /^[A-Z_]*(PASSWORD|TOKEN)[A-Z_]*=/m);

  assert.match(plan.unit, /WantedBy=default\.target/);
  assert.match(plan.unit, /ProtectSystem=strict/);
  assert.doesNotMatch(plan.unit, /^User=/m);
  assert.match(plan.unit, /WorkingDirectory=\/srv\/inumio/);
  assert.match(plan.unit, /EnvironmentFile=\/home\/tester\/\.config\/inumio\/inumio\.env/);
  assert.match(plan.unit, /NoNewPrivileges=yes/);

  assert.equal(isManagedContent(plan.instance, plan.unit), true);
  assert.equal(isManagedContent(plan.instance, plan.environment), true);
  assert.equal(isManagedContent('someone-else', plan.unit), false);
});

test('the system plan hardens the unit and enables secure cookies for HTTPS', () => {
  const plan = rootPlan(['--url', 'https://chat.example.com']);
  assert.equal(plan.mode, 'system');
  assert.equal(plan.serviceUser, 'inumio');
  assert.equal(plan.dataDir, '/var/lib/inumio');
  assert.equal(plan.envFile, '/etc/inumio/inumio.env');
  assert.equal(plan.manifestFile, '/etc/inumio/inumio.json');
  assert.equal(plan.unitFile, '/etc/systemd/system/inumio.service');
  assert.match(plan.environment, /INUMIO_COOKIE_SECURE="1"/);
  assert.match(plan.unit, /^User=inumio$/m);
  assert.match(plan.unit, /^ProtectSystem=strict$/m);
  assert.match(plan.unit, /^ReadWritePaths="\/var\/lib\/inumio"$/m);
  assert.match(plan.unit, /WantedBy=multi-user\.target/);
  assert.match(plan.unit, /ExecStart="\/usr\/bin\/node" --disable-warning=ExperimentalWarning "\/opt\/inumio\/dist\/server\/index\.js"/);
});

test('paths with spaces and percent signs are rendered without becoming shell syntax', () => {
  const plan = rootPlan(
    [
      '--url',
      'https://chat.example.com',
      '--data-dir',
      '/var/lib/inumio % data',
    ],
    {
      appDir: '/opt/Inumio App',
      nodePath: '/opt/node % bin/node',
    },
  );
  assert.match(plan.unit, /^WorkingDirectory=\/opt\/Inumio App$/m);
  assert.match(plan.unit, /^EnvironmentFile=\/etc\/inumio\/inumio.env$/m);
  assert.match(plan.unit, /^ReadWritePaths="\/var\/lib\/inumio %% data"$/m);
  assert.match(
    plan.unit,
    /^ExecStart="\/opt\/node %% bin\/node" --disable-warning=ExperimentalWarning "\/opt\/Inumio App\/dist\/server\/index\.js"$/m,
  );
  assert.equal(plan.unit.includes('$('), false);
  assert.equal(plan.unit.includes('`'), false);
  assert.equal(plan.environment.includes('$('), false);
});

test('installer path validation refuses dangerous or ambiguous targets', () => {
  assert.throws(
    () => userPlan(['--url', 'http://chat.example.com']),
    /needs --allow-http/,
  );
  assert.throws(
    () => rootPlan(['--host', '0.0.0.0']),
    /non-loopback bind requires --url/,
  );
  assert.throws(
    () => rootPlan(['--url', 'https://chat.example.com/path']),
    /without a path/,
  );
  assert.throws(
    () => rootPlan(['--url', 'https://user:pass@chat.example.com']),
    /username or password/,
  );
  assert.throws(
    () => rootPlan(['--url', 'https://chat.example.com/?x=1']),
    /without a path/,
  );
  assert.throws(
    () => rootPlan(['--url', 'ftp://chat.example.com']),
    /http or https/,
  );
  assert.throws(
    () => userPlan(['--data-dir', 'relative/path']),
    /absolute/,
  );
  assert.throws(
    () => userPlan(['--data-dir', '/srv/inumio/data']),
    /must not contain each other/,
  );
  assert.throws(
    () => rootPlan(['--user', 'root']),
    /must not run as root/,
  );
  assert.throws(
    () => userPlan(['--data-dir', '/']),
    /filesystem root/,
  );
});

test('a manifest is reusable only for the same configuration', () => {
  const plan = rootPlan(['--url', 'https://chat.example.com']);
  const manifest = manifestFor(plan, {
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:01:00.000Z',
    serviceUid: 999,
    serviceGid: 999,
  });
  assert.equal(manifestsAgree(manifest, plan), undefined);
  const changed = rootPlan(['--url', 'https://chat.example.com', '--port', '3310']);
  assert.match(manifestsAgree(manifest, changed) ?? '', /differs in: port/);
  assert.match(manifestsAgree({ ...manifest, managedBy: 'someone' as 'inumio-installer' }, plan) ?? '', /not written/);
  assert.equal(setupLinkFor('https://chat.example.com/', 'abc_DEF-123'), 'https://chat.example.com/setup#token=abc_DEF-123');
});

test('database preparation arms once, rotates, and never revives a completed setup', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-installer-db-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'inumio.sqlite');

  assert.throws(
    () => prepareSetupDatabase(dbPath, migrations, 'link'),
    /no database/,
  );
  const empty = openDatabase(dbPath, migrations);
  empty.db.close();
  assert.throws(
    () => prepareSetupDatabase(dbPath, migrations, 'link'),
    /no pending setup/,
  );
  const armed = prepareSetupDatabase(dbPath, migrations, 'install');
  assert.equal(armed.action, 'armed');
  assert.ok(armed.token.length >= 32);
  assert.ok(Date.parse(armed.expiresAt) > Date.now());

  const rotated = prepareSetupDatabase(dbPath, migrations, 'install');
  assert.equal(rotated.action, 'rotated');
  assert.notEqual(rotated.token, armed.token);

  const relinked = prepareSetupDatabase(dbPath, migrations, 'link');
  assert.equal(relinked.action, 'rotated');
  assert.notEqual(relinked.token, rotated.token);

  const { db } = openDatabase(dbPath, migrations);
  db.prepare(
    `UPDATE instance_setup
        SET state = 'complete', token_hash = NULL, token_expires_at = NULL,
            completed_at = ?, completed_by = NULL
      WHERE id = 1`,
  ).run(new Date().toISOString());
  db.close();

  assert.throws(
    () => prepareSetupDatabase(dbPath, migrations, 'install'),
    /already complete/,
  );
  assert.throws(
    () => prepareSetupDatabase(dbPath, migrations, 'link'),
    /already complete/,
  );
});

test('the install entry point refuses an unmanaged unit before building or changing anything', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-installer-shell-'));
  const config = path.join(dir, 'config');
  const unitDir = path.join(config, 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  fs.writeFileSync(
    path.join(unitDir, 'inumio.service'),
    '# A hand-written service this installer does not own\n',
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync(
    'bash',
    [path.join(repoRoot, 'deploy', 'install.sh'), '--mode', 'user', '--instance', 'inumio'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        XDG_CONFIG_HOME: config,
        HOME: dir,
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /was not written by this installer/);
  assert.equal(fs.readFileSync(path.join(unitDir, 'inumio.service'), 'utf8').includes('hand-written'), true);
  assert.equal(fs.existsSync(path.join(config, 'inumio')), false);
});

test('the packaged release entry point is executable and syntactically valid', () => {
  const entry = path.join(repoRoot, 'deploy', 'release', 'install.sh');
  const stats = fs.statSync(entry);
  assert.equal((stats.mode & 0o111) !== 0, true);
  const syntax = spawnSync('bash', ['-n', entry], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test('the packaged release installer wires the live-update prompt and root bootstrap', () => {
  const entry = path.join(repoRoot, 'deploy', 'release', 'install.sh');
  const source = fs.readFileSync(entry, 'utf8');
  assert.match(source, /updates_prompt "\$here" "\$@"/);
  assert.match(source, /bootstrap-main\.js/);
  assert.match(source, /--enable-updates/);
  assert.match(source, /--disable-updates/);
  assert.match(source, /--feed "\$official_feed"/);
  assert.match(source, /--health-url "\$health_url"/);
});

test('the development install entry point is executable and syntactically valid', () => {
  const entry = path.join(repoRoot, 'deploy', 'install.sh');
  const stats = fs.statSync(entry);
  assert.equal((stats.mode & 0o111) !== 0, true);
  const syntax = spawnSync('bash', ['-n', entry], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
});
