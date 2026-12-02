import type { ActionResult } from '../../../core/web/apiTypes.ts';
import { plainText } from '../../../core/web/errors.ts';
import { portalIds, readPeople, textNames, type People } from '../read/people.ts';
import type { AdminServices } from './services.ts';

/**
 * The answer of an action: the confirmation of the bot and the notes of the service, as plain
 * text with the names of the server. The web shows its own title and the notes as warnings.
 *
 * The action is already done: the names come from the last read of the server, and Discord is read only when there
 * is none yet. When that read fails a user is named by id (`@123…`): the answer never waits for a read of the whole
 * server that is due, nor fails with it. `channel` names the channels the message mentions (an event's channel).
 */
export async function actionResult(
  s: Pick<AdminServices, 'deps' | 'directory'>,
  message: string,
  notes: readonly string[] = [],
  channel: (id: string) => string | null = () => null,
): Promise<ActionResult> {
  const dir = s.directory.peek() ?? (await s.directory.snapshot().catch(() => null));
  // The people without Discord the texts name (`<portal:…>`); a failed read leaves them as "Portal member (portal)".
  const people: People = await readPeople(s.deps, portalIds([message, ...notes])).catch(() => new Map());
  const names = { ...textNames(dir, people), channel };
  return { message: plainText(message, names), notes: notes.map((note) => plainText(note, names)) };
}
