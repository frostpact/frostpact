import type { Page } from '@playwright/test';
import type { PortalChannel, PortalForumPostPage, PortalSuggestionList } from '@api/portal';
import { checkPage, THEMES } from '../axe';
import { expect, signInWithLink, test } from './fixtures';

/** The path of a page of the portal that needs an id of the seed, read from the API after signing in. */
export async function seedPaths(page: Page) {
  const { channels } = (await (await page.request.get('/api/portal/channels')).json()) as {
    channels: PortalChannel[];
  };
  const chat = channels.find((c) => c.name === 'elm-chat');
  const guides = channels.find((c) => c.name === 'guides');
  const shots = channels.find((c) => c.name === 'screenshots');
  const help = channels.find((c) => c.name === 'help');
  const list = (await (await page.request.get('/api/portal/suggestions')).json()) as PortalSuggestionList;
  const suggestion = list.suggestions.find((s) => s.title === 'More bear traps');
  if (!chat || !suggestion || !guides || !shots || !help)
    throw new Error('the seed has no elm-chat, More bear traps, #guides, #help or #screenshots');
  const first = (await (
    await page.request.get(`/api/portal/forums/${guides.id}/posts`)
  ).json()) as PortalForumPostPage;
  if (!first.pinned) throw new Error('the seed has no pinned post in #guides');
  return {
    channel: `/portal/chat/${chat.id}`,
    suggestion: `/portal/suggestions/${suggestion.id}`,
    forum: `/portal/chat/forum/${guides.id}`,
    post: `/portal/chat/forum/${guides.id}/${first.pinned.id}`,
    media: `/portal/chat/forum/${shots.id}`,
    newPost: `/portal/chat/forum/${help.id}/new`,
  };
}

/**
 * The pages of a member, as Sasha of the seed: home (the chat), a channel, the events, the gift codes, the profile,
 * More, the donations, the notifications, the tickets and the suggestions with their forms, a forum, a post, a
 * media channel and a new post. In three groups: each page load opens the stream again, 10 a minute per session.
 */
const GROUPS: ((paths: Awaited<ReturnType<typeof seedPaths>>) => string[])[] = [
  (p) => [
    '/portal/chat',
    p.channel,
    '/portal/events',
    '/portal/giftcodes',
    '/portal/profile',
    '/portal/more',
  ],
  (p) => [
    '/portal/donations',
    '/portal/notifications',
    '/portal/tickets',
    '/portal/tickets/new',
    '/portal/suggestions',
    p.suggestion,
    '/portal/suggestions/new',
  ],
  (p) => [p.forum, p.post, p.media, p.newPost],
];

/** The axe checks of the portal, in both themes; the phone and the desktop projects each run them. */
export function describeAxeChecks(): void {
  for (const theme of THEMES) {
    test.describe(`the portal in the ${theme} theme passes the WCAG A and AA checks of axe`, () => {
      test.use({ colorScheme: theme, reducedMotion: 'reduce' });

      test('on Sign in, Register and the page of a request waiting', async ({ page, consoleErrors }) => {
        await page.goto('/portal/signin');
        await checkPage(page, 'Sign in');
        await page.goto('/portal/register');
        await checkPage(page, 'Register');
        await signInWithLink(page, 'Mirek');
        await checkPage(page, 'a request waiting');
        expect(consoleErrors).toEqual([]);
      });

      for (const [i, group] of GROUPS.entries()) {
        test(`on the pages of a member, group ${i + 1}`, async ({ page, consoleErrors }) => {
          test.setTimeout(60_000);
          await signInWithLink(page, 'Sasha');
          for (const path of group(await seedPaths(page))) {
            await page.goto(path);
            await checkPage(page, path);
          }
          expect(consoleErrors).toEqual([]);
        });
      }
    });
  }
}
