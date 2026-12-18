import { loadControllerConfig } from './controller-config.js';

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  return args[index + 1];
}

async function main(): Promise<void> {
  const configFile = argValue(process.argv.slice(2), '--config');
  if (!configFile) {
    console.error('usage: controller.js --config <path>');
    process.exitCode = 2;
    return;
  }
  const loaded = loadControllerConfig(configFile);
  await loaded.controller.start();
  console.log(`Inumio update controller listening on ${loaded.config.socketPath}`);
  console.log(`installation: ${loaded.config.layout.instance}`);
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: closing update controller`);
    try {
      await loaded.controller.close();
      process.exit(0);
    } catch (error) {
      console.error('update controller shutdown failed', error);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void stop('SIGINT'));
  process.on('SIGTERM', () => void stop('SIGTERM'));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
