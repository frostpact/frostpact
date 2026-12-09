// The memory the caches of discord.js take for a server of a given size, with the defaults of discord.js and with the
// caches of the bot: a client with no login fills a server through the events of the gateway and measures the heap.
//
//   node --expose-gc scripts/discord-cache-memory.ts [members] [channels] [messages per channel]
//
// Defaults: 1000 members, 80 text channels, 200 messages each (what discord.js keeps for a channel by default).
import { ChannelType, type ClientOptions } from 'discord.js';
import { clientOptions } from '../src/core/intents.ts';
import { createBridgeModule } from '../src/modules/bridge/index.ts';
import { offlineDiscord, rawMessage, rawUser, snowflake } from '../tests/helpers/offlineDiscord.ts';

const gc = (globalThis as { gc?: () => void }).gc;
if (gc === undefined) {
  console.error('Run it with node --expose-gc.');
  process.exit(1);
}
const [members = 1000, channels = 80, perChannel = 200] = process.argv.slice(2).map(Number);
const TEXT =
  'A message of an ordinary length in a chat of the server, with a few more words to reach about one hundred and ' +
  'sixty characters.';

/** The heap in use after two full collections. */
const heap = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};
const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);

async function measure(name: string, options: ClientOptions): Promise<void> {
  const start = heap();
  const d = offlineDiscord(options);
  for (let i = 1; i < members; i++) d.addMember(rawUser(snowflake(), `Player ${i}`));
  const afterMembers = heap();
  for (let c = 0; c < channels; c++) {
    const channelId = snowflake();
    d.packet('CHANNEL_CREATE', {
      id: channelId,
      type: ChannelType.GuildText,
      guild_id: d.guild.id,
      name: `channel-${c}`,
      position: c + 2,
      permission_overwrites: [],
      parent_id: null,
    });
    for (let m = 0; m < perChannel; m++) d.packet('MESSAGE_CREATE', rawMessage(d, channelId, TEXT));
  }
  const end = heap();
  console.log(
    `${name}: ${members} members ${mb(afterMembers - start)} MB, ` +
      `${channels} channels with ${perChannel} messages each ${mb(end - afterMembers)} MB, total ${mb(end - start)} MB`,
  );
  await d.close();
}

const bot = clientOptions([createBridgeModule()]);
await measure('discord.js defaults', { intents: bot.intents, partials: bot.partials });
await measure('frostpact', bot);
