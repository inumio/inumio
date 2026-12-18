import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp, type App } from './app.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  // The entry path is what the admin restart re-executes. It is present for both the
  // built server (`node dist/server/index.js`) and the tsx entry used by `npm run dev`.
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
  const restartable =
    config.restartMode === 'exit' || Boolean(entry && fs.existsSync(entry));
  let app: App | undefined;
  let restarting = false;

  const onRestart = restartable
    ? (): void => {
        if (restarting) return;
        restarting = true;
        void (async () => {
          console.log(`restart: mode=${config.restartMode}; stopping the current process`);
          try {
            // Release the HTTP/WS listeners and SQLite before the replacement starts.
            await app?.close();
          } catch (error) {
            console.error('restart: shutdown failed', error);
          }
          if (config.restartMode === 'exit') {
            console.log('restart: exiting with code 1; the service manager must restart this process');
            setTimeout(() => process.exit(1), 100);
            return;
          }
          if (!entry) {
            console.error('restart: no entry point; cannot spawn a replacement');
            setTimeout(() => process.exit(1), 100);
            return;
          }
          const args = [...process.execArgv, entry, ...process.argv.slice(2)];
          console.log(`restart: spawning ${process.execPath} ${args.join(' ')}`);
          const child = spawn(process.execPath, args, {
            cwd: process.cwd(),
            env: process.env,
            detached: true,
            stdio: 'inherit',
          });
          child.on('error', (error) => console.error('restart: spawn failed', error));
          child.unref();
          console.log(`restart: new pid ${child.pid ?? 'unknown'}`);
          // The child has already received the port; leave a moment for exec, then exit.
          setTimeout(() => process.exit(0), 200);
        })();
      }
    : undefined;

  app = await createApp(config, onRestart ? { onRestart } : {});
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    app!.server.once('error', onError);
    app!.server.listen(config.port, config.host, () => {
      app!.server.off('error', onError);
      resolve();
    });
  });
  const port = app.port();
  console.log(`Inumio ${config.version} listening on http://${config.host}:${port}`);
  console.log(`database: ${config.dbPath}`);
  console.log(`restart mode: ${config.restartMode}`);
  if (app.applied.length > 0) {
    console.log(`migrations applied: ${app.applied.map((m) => m.file).join(', ')}`);
  }
  if (!restartable) {
    console.warn('admin restart is unavailable: cannot resolve the server entry point');
  }

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: shutting down`);
    try {
      await app!.close();
      process.exit(0);
    } catch (error) {
      console.error('shutdown failed', error);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error('failed to start Inumio', error);
  process.exitCode = 1;
});
