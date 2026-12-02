import { startApp } from './app.ts';
import { loadConfig } from './core/config.ts';

const stop = await Promise.resolve()
  .then(() => startApp(loadConfig(process.env)))
  .catch((err: unknown) => {
    console.error('fatal: the bot could not start', err);
    process.exit(1);
  });

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`received ${signal}, shutting down`);
  try {
    await stop();
    process.exit(0);
  } catch (err) {
    console.error('shutdown failed', err);
    process.exit(1);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
