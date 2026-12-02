import { OAuth2Scopes, PermissionsBitField } from 'discord.js';
import { BOT_GUILD_PERMISSIONS } from '../src/core/botPermissions.ts';

const appId = process.argv[2];
if (!appId || !/^\d{17,20}$/.test(appId)) {
  console.error('usage: node scripts/invite-url.ts <APPLICATION_ID>');
  process.exit(1);
}
const url = new URL('https://discord.com/oauth2/authorize');
url.searchParams.set('client_id', appId);
url.searchParams.set('scope', [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands].join(' '));
url.searchParams.set('permissions', new PermissionsBitField([...BOT_GUILD_PERMISSIONS]).bitfield.toString());
console.log(url.toString());
