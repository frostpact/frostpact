import { generateVAPIDKeys } from 'web-push';

/** The two lines of the env file: base64url keys, no quotes. */
export function vapidLines(keys: { publicKey: string; privateKey: string } = generateVAPIDKeys()): string {
  return `VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\n`;
}

/**
 * Prints the new keys into a file, never on a screen: `pnpm -s vapid:generate >> .env` here, on the
 * server `docker compose … run --rm --no-deps -T bot node src/tools/vapidGenerate.ts >> .env.production` (deploy/README.md).
 */
export function main(
  out: Pick<NodeJS.WriteStream, 'isTTY' | 'write'> = process.stdout,
  err: Pick<NodeJS.WriteStream, 'write'> = process.stderr,
): number {
  if (out.isTTY) {
    err.write(
      'Refusing to show the VAPID private key on a terminal: append the output to the env file (>> .env).\n',
    );
    return 1;
  }
  out.write(vapidLines());
  return 0;
}

if (import.meta.main) process.exitCode = main();
