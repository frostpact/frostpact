import type { Page } from '@playwright/test';
import type { PortalChannel, PortalSuggestionList } from '@api/portal';
import { checkPage, THEMES } from '../axe';
import { expect, signInWithLink, test } from './fixtures';

/** The path of a page of the portal that needs an id of the seed, read from the API after signing in. */
async function seedPaths(page: Page) {
  const { channels } = (await (await page.request.get('/api/portal/channels')).json()) as {
    channels: PortalChannel[];
  };
  const chat = channels.find((c) => c.name === 'elm-chat');
  const list = (await (await page.request.get('/api/portal/suggestions')).json()) as PortalSuggestionList;
  const suggestion = list.suggestions.find((s) => s.title === 'More bear traps');
  if (!chat || !suggestion) throw new Error('the seed has no elm-chat or no More bear traps');
  return { channel: `/portal/chat/${chat.id}`, suggestion: `/portal/suggestions/${suggestion.id}` };
}

/**
 * The pages of a member, as Sasha of the seed: home (the chat), a channel, the events, the gift codes, the profile,
 * More, the donations, the notifications, the tickets and the suggestions with their forms. In two groups: each page
 * load opens the stream again, 10 a minute per session.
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
