declare const identityBrand: unique symbol;

/** The id of a person the bot knows: a uuid, never a Discord snowflake. */
export type IdentityId = string & { readonly [identityBrand]: true };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isIdentityId(v: string): v is IdentityId {
  return UUID.test(v);
}

/** The canonical form is lowercase: Postgres returns uuids in lowercase. */
export function asIdentityId(v: string): IdentityId {
  if (!isIdentityId(v)) throw new Error(`not an identity id: ${v}`);
  return v.toLowerCase() as IdentityId;
}

/** A person: the identity, and the snowflake when the person has Discord. */
export interface Person {
  id: IdentityId;
  discordUserId: string | null;
}

/**
 * A person in text that is stored (audit targets, notes): the Discord mention, or a portal token that the readers
 * (formatAudit, plainText) turn into the nickname. Never sent to Discord as it is: see IdentityRepo.discordText.
 */
export function mention(p: Person): string {
  return p.discordUserId === null ? `<portal:${p.id}>` : `<@${p.discordUserId}>`;
}

export const PORTAL_TOKEN = /<portal:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;
