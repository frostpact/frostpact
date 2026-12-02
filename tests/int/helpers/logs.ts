import { Writable } from 'node:stream';
import { createLogger, type Logger } from '../../../src/core/logger.ts';

/** A logger at debug level whose lines the test reads: one JSON line per entry, in order. */
export function captureLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger(
    'debug',
    new Writable({
      write(chunk: Buffer, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    }),
  );
  return { logger, lines };
}
