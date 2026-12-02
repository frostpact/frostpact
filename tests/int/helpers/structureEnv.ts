import pino from 'pino';
import { AuditLog } from '../../../src/core/audit.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { DrizzleManagedStore } from '../../../src/core/managed.ts';
import type { Actor, ActorLevel } from '../../../src/core/permissions.ts';
import {
  AllianceRepo,
  type Alliance,
  type AllianceKind,
} from '../../../src/modules/structure/allianceRepo.ts';
import { SetupService } from '../../../src/modules/structure/setupService.ts';
import { loadTemplate } from '../../../src/modules/structure/template.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { testIdentity } from '../../helpers/people.ts';
import { testPanels } from '../../fakes/testPanels.ts';

export interface EnvOptions {
  alliances?: { tag: string; kind: AllianceKind }[];
  /** Panel kinds given a test header; leave out the ones a test registers itself. */
  panelKinds?: string[];
}

/** A server built from the shipped template on a fake gateway, backed by the real test database. */
export async function structureEnv(db: Db, opts: EnvOptions = {}) {
  const logger = pino({ level: 'silent' });
  const gw = new FakeGateway();
  const managed = new DrizzleManagedStore(db);
  const repo = new AllianceRepo(db);
  const posted: string[] = [];
  const identities = new IdentityRepo(db);
  const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
  const panels = testPanels(opts.panelKinds);
  const template = loadTemplate('config');
  const setup = new SetupService({
    db,
    gateway: () => gw,
    template: () => template,
    panels,
    managed,
    alliances: repo,
    adminRoleId: 'admin',
    logger,
  });
  const created: Alliance[] = [];
  for (const a of opts.alliances ?? []) {
    created.push(await repo.create({ tag: a.tag, name: `${a.tag} alliance`, kind: a.kind, kid: 1234 }));
  }
  const { report } = await setup.apply();
  if (report.error) throw new Error(report.error);
  return { gw, managed, repo, audit, identities, posted, setup, panels, created, logger };
}

export function actorOf(
  level: ActorLevel,
  allianceId: number | null,
  name = `user-${level}`,
  isAdmin = false,
): Actor {
  return {
    identityId: testIdentity(name),
    discordUserId: name,
    isAdmin,
    isModerator: false,
    allianceId,
    level,
  };
}

/** A user with the Moderator role: no alliance unless given, never Admin. */
export function moderatorOf(
  name = 'moderator',
  allianceId: number | null = null,
  level: ActorLevel = 0,
): Actor {
  return {
    identityId: testIdentity(name),
    discordUserId: name,
    isAdmin: false,
    isModerator: true,
    allianceId,
    level,
  };
}
