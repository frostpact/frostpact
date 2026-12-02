import { WhiteoutStatsProvider } from '../src/adapters/whiteoutstats.ts';
import { userAgent } from '../src/core/userAgent.ts';

const fid = process.argv[2];
const apiKey = process.env.WHITEOUTSTATS_API_KEY;
if (!fid || !apiKey) {
  console.error('usage: node --env-file=.env scripts/wos-lookup.ts <PLAYER_ID>');
  process.exit(1);
}
const result = await new WhiteoutStatsProvider({
  apiKey,
  userAgent: userAgent('dev', 'alliance member lookup'),
}).lookup(fid);
console.log(JSON.stringify(result, null, 2));
