import type { Locator, Page } from '@playwright/test';
import {
  composerOf,
  discordForward,
  discordSay,
  discordSent,
  expect,
  openChannel,
  resetSeed,
  signInToChat,
  signInWithLink,
  test,
} from './fixtures';

resetSeed();

/** A 1x1 PNG: a picture the browser can decode, for the thumbnail of the composer. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const messageOf = (page: Page, text: string): Locator => page.locator('[id^="m-"]').filter({ hasText: text });
const send = (page: Page) => page.getByRole('button', { name: 'Send' });

test('Sasha reads the conversation, writes, and Discord gets it as "Sasha · portal"', async ({
  page,
  request,
  consoleErrors,
}) => {
  // The first page after signing in is the chat, with the unread messages of the channel.
  await signInToChat(page);
  const row = page.getByRole('link', { name: /# elm-chat/ });
  await expect(row.getByText('2 new messages')).toBeAttached();
  await row.click();

  await expect(messageOf(page, 'Welcome to the chat, Sasha!')).toBeVisible();
  // The picture comes from the cache of the portal, not from Discord; its text alternative is the alt text of Discord.
  const picture = page.getByRole('img', { name: 'The map of the rally for tonight' });
  await expect(picture).toHaveAttribute('src', /^\/media\/a\//);
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  await composerOf(page, 'elm-chat').fill('Hello from the portal');
  await send(page).click();
  const mine = messageOf(page, 'Hello from the portal');
  await expect(mine).toBeVisible();
  await expect(mine.getByText('Sending…')).toHaveCount(0);
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => [m.username, m.content]))
    .toEqual([['Sasha · portal', 'Hello from the portal']]);
  expect(consoleErrors).toEqual([]);
});

test('a message written on Discord appears without reloading', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  await discordSay(request, 'elm-chat', 'Live from Discord');
  await expect(messageOf(page, 'Live from Discord')).toBeVisible();
});

test('a message forwarded on Discord shows the text of the original and says it is forwarded', async ({
  page,
  request,
}) => {
  await openChannel(page, 'elm-chat');
  await discordForward(request, 'elm-chat', 'Rally at 20:00');
  const forwarded = messageOf(page, 'Rally at 20:00');
  await expect(forwarded).toBeVisible();
  await expect(forwarded.getByText('Forwarded', { exact: true })).toBeVisible();
  await discordSay(request, 'elm-chat', 'Not a forward');
  await expect(messageOf(page, 'Not a forward').getByText('Forwarded', { exact: true })).toHaveCount(0);
});

test('a message that arrived while Sasha was on the list is there when she enters the channel', async ({
  page,
  request,
}) => {
  let streams = 0;
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/portal/stream') streams++;
  });
  await signInToChat(page);
  await discordSay(request, 'elm-chat', 'Said while on the list');
  // The list follows the same stream: the count moves before she opens the channel.
  await expect(page.getByRole('link', { name: /# elm-chat/ }).getByText('3 new messages')).toBeAttached();
  await page.getByRole('link', { name: /# elm-chat/ }).click();
  await expect(messageOf(page, 'Said while on the list')).toBeVisible();

  // And back and forth: the channel left open does not keep a stale copy.
  await page.getByRole('link', { name: 'Back to the channels' }).click();
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await discordSay(request, 'elm-chat', 'Said on the way back');
  await page.getByRole('link', { name: /# elm-chat/ }).click();
  await expect(messageOf(page, 'Said on the way back')).toBeVisible();
  await expect(messageOf(page, 'Said while on the list')).toBeVisible();
  // One stream for the whole visit: going to the list and back did not open another one.
  expect(streams).toBe(1);
});

test('Reply quotes the message on Discord', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  await messageOf(page, 'Welcome to the chat, Sasha!')
    .getByRole('button', { name: 'Message actions' })
    .click();
  await page.getByRole('dialog', { name: 'Message actions' }).getByRole('button', { name: 'Reply' }).click();
  await expect(page.getByText('Replying to Vik')).toBeVisible();
  await composerOf(page, 'elm-chat').fill('Thanks!');
  await send(page).click();
  await expect(messageOf(page, 'Thanks!')).toBeVisible();
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual([expect.stringMatching(/^> ↪ Vik: .*\n?[\s\S]*Thanks!$/)]);
});

// The console is watched by hand here. The bytes of the test route are the blocks of a phone photo, not a picture:
// a bare <img src="blob:…"> with them, on a page with no code of ours, makes Chromium log "Connecting to 'blob:…'
// violates connect-src" (shown by a probe in the session). Any other error still fails; a real picture is the PNG test.
test('an image goes to Discord without its GPS', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 401|^Connecting to 'blob:/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await openChannel(page, 'elm-chat');
  const photo = await (await request.get('/auth/test/gps.jpg')).body();
  expect(photo.byteLength).toBeGreaterThan(0);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'IMG_0001.jpg',
    mimeType: 'image/jpeg',
    buffer: photo,
  });
  await expect(page.getByRole('status', { name: 'Uploading…' })).toHaveCount(0);
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).flatMap((m) => m.files))
    .toEqual([expect.objectContaining({ name: 'image-1.jpg', gps: false })]);
  expect(errors).toEqual([]);
});

test('a picture chosen in the composer shows its thumbnail and sends with a quiet console', async ({
  page,
  request,
  consoleErrors,
}) => {
  await openChannel(page, 'elm-chat');
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: PNG });
  // The thumbnail is a blob: URL: the Content-Security-Policy of the portal lets it load.
  const thumbnail = page.getByRole('img', { name: 'pixel.png' }).first();
  await expect(thumbnail).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).flatMap((m) => m.files.map((f) => f.name)))
    .toEqual(['image-1.png']);
  expect(consoleErrors).toEqual([]);
});

test('a failed send says so, and Retry sends it', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  expect((await request.post('/auth/test/webhook-fail', { data: { times: 3 } })).status()).toBe(204);
  await composerOf(page, 'elm-chat').fill('This will fail first');
  await send(page).click();
  const failed = messageOf(page, 'This will fail first');
  await expect(failed.getByText('Not sent.')).toBeVisible();
  expect(await discordSent(request, 'elm-chat')).toEqual([]);
  await failed.getByRole('button', { name: 'Retry' }).click();
  await expect(failed.getByText('Not sent.')).toHaveCount(0);
  await expect(failed.getByText('Sending…')).toHaveCount(0);
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual(['This will fail first']);
});

test('a failed send stays "Not sent." when the read of the page answers after the stream', async ({
  page,
  request,
}) => {
  await openChannel(page, 'elm-chat');
  // Each of the three attempts fails after 200 ms: the read that follows the send finds the row still sending.
  expect((await request.post('/auth/test/webhook-fail', { data: { times: 3, delayMs: 200 } })).status()).toBe(
    204,
  );
  // Its answer reaches the page a second late, after the stream said `failed`.
  const messages = /\/api\/portal\/channels\/[^/]+\/messages$/;
  await page.route(messages, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({ response });
  });
  const reread = page.waitForResponse(
    (r) => r.request().method() === 'GET' && messages.test(new URL(r.url()).pathname),
  );
  await composerOf(page, 'elm-chat').fill('This will fail first');
  await send(page).click();
  const failed = messageOf(page, 'This will fail first');
  await expect(failed.getByText('Not sent.')).toBeVisible();
  await reread;
  // The answer is applied a few milliseconds after it arrives: 300 ms is far longer. It said `sending`.
  await page.waitForTimeout(300);
  await expect(failed.getByText('Sending…')).toHaveCount(0);
  await expect(failed.getByText('Not sent.')).toBeVisible();
});

test('Sasha edits and deletes her message, here and on Discord', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  await composerOf(page, 'elm-chat').fill('To be edited');
  await send(page).click();
  const mine = messageOf(page, 'To be edited');
  await expect(mine).toBeVisible();
  await expect.poll(async () => (await discordSent(request, 'elm-chat')).length).toBe(1);

  await mine.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('dialog', { name: 'Message actions' }).getByRole('button', { name: 'Edit' }).click();
  await expect(composerOf(page, 'elm-chat')).toHaveValue('To be edited');
  await composerOf(page, 'elm-chat').fill('Now it is edited');
  await send(page).click();
  const edited = messageOf(page, 'Now it is edited');
  await expect(edited).toBeVisible();
  await expect(edited.getByText('(edited)')).toBeVisible();
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual(['Now it is edited']);

  await edited.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('dialog', { name: 'Message actions' }).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete' }).getByRole('button', { name: 'Delete' }).click();
  await expect(messageOf(page, 'Now it is edited')).toHaveCount(0);
  await expect.poll(async () => (await discordSent(request, 'elm-chat')).length).toBe(0);
});

test('Enter is a new line on a phone, and the button sends', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  const box = composerOf(page, 'elm-chat');
  await box.fill('first line');
  await box.press('Enter');
  await box.pressSequentially('second line');
  await expect(box).toHaveValue('first line\nsecond line');
  expect(await discordSent(request, 'elm-chat')).toEqual([]);
  await send(page).click();
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual(['first line\nsecond line']);
});

test('a mention chosen with the arrows and Enter reaches Discord as a mention', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  const box = composerOf(page, 'elm-chat');
  await box.fill('Hello ');
  await box.pressSequentially('@');
  const options = page.getByRole('option');
  await expect(options.first()).toBeVisible();
  // Candidates of the channel: the three members with Discord and the role of ELM (the list is sorted by name).
  await expect(options).toHaveCount(3);
  const names = await options.locator('span.truncate').allTextContents();
  const target = names.indexOf('Snowfall');
  expect(target).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < target; i++) await box.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toContainText('Snowfall');
  await box.press('Enter');
  await expect(box).toHaveValue('Hello @Snowfall ');
  await send(page).click();
  // A person with Discord is a real mention of their user; the server never sends an identity of the portal.
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual(['Hello <@300000000000000005>']);
});

test('Escape closes the list of people, and it stays closed while the same name goes on', async ({
  page,
}) => {
  await openChannel(page, 'elm-chat');
  const box = composerOf(page, 'elm-chat');
  await box.fill('Hello ');
  await box.pressSequentially('@');
  await expect(page.getByRole('listbox')).toBeVisible();
  await box.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await box.pressSequentially('Sn');
  await expect(box).toHaveValue('Hello @Sn');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await box.pressSequentially(' @');
  await expect(page.getByRole('listbox')).toBeVisible();
});

test('Tab stays inside the menu of a message and inside a picture opened full size', async ({ page }) => {
  await openChannel(page, 'elm-chat');
  await messageOf(page, 'Welcome to the chat, Sasha!')
    .getByRole('button', { name: 'Message actions' })
    .click();
  const menu = page.getByRole('dialog', { name: 'Message actions' });
  await expect(menu).toBeVisible();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  await expect(menu.locator(':focus')).toHaveCount(1);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Tab');
  await expect(menu.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await page.getByRole('button', { name: 'Open the image: The map of the rally for tonight' }).click();
  const viewer = page.getByRole('dialog', { name: 'The map of the rally for tonight' });
  await expect(viewer.getByRole('img', { name: 'The map of the rally for tonight' })).toBeVisible();
  await expect(viewer).toBeVisible();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(viewer.locator(':focus')).toHaveCount(1);
});

test('a closed spoiler hides its text and a tap shows it', async ({ page, request }) => {
  await openChannel(page, 'elm-chat');
  await discordSay(request, 'elm-chat', 'The code is ||hidden words||');
  const spoiler = page.getByRole('button', { name: 'Spoiler: tap to show' });
  await expect(spoiler).toBeVisible();
  await expect(page.getByText('hidden words')).toBeHidden();
  await spoiler.tap();
  await expect(page.getByText('hidden words')).toBeVisible();
});

test.describe('older messages', () => {
  // More than one page (50) in a channel: Discord says 55 lines, the first page ends at "Line 06".
  async function fill(request: Parameters<typeof discordSay>[0]) {
    for (let i = 1; i <= 55; i++) await discordSay(request, 'general', `Line ${String(i).padStart(2, '0')}`);
  }

  test('Load older keeps the message Sasha was reading in place (the button)', async ({ page, request }) => {
    // Without the observer of the top of the list the button is the only way: the test chooses the moment.
    await page.addInitScript(() => {
      (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    });
    await fill(request);
    await openChannel(page, 'general');
    const log = page.getByRole('log', { name: '# general' });
    await expect(messageOf(page, 'Line 55')).toBeVisible();
    await log.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(page.getByRole('button', { name: 'Load older messages' })).toBeVisible();
    // "Line 06" loses its header once the older page puts Vik's run above it, so the line under it is the marker.
    const before = (await messageOf(page, 'Line 07').boundingBox())!.y;
    await page.getByRole('button', { name: 'Load older messages' }).click();
    await expect(messageOf(page, 'Line 05')).toBeAttached();
    // One page did not push the reader up or down: the same message stays where it was, to a few pixels.
    await expect
      .poll(async () => Math.abs((await messageOf(page, 'Line 07').boundingBox())!.y - before))
      .toBeLessThanOrEqual(3);
    await expect(page.getByText('This is the beginning of the channel in the portal.')).toBeVisible();
  });

  test('Load older keeps the message in place when the top of the list asks for it', async ({
    page,
    request,
  }) => {
    await fill(request);
    await openChannel(page, 'general');
    const log = page.getByRole('log', { name: '# general' });
    await expect(messageOf(page, 'Line 55')).toBeVisible();
    // 300 px under the top the observer does not ask yet (it looks 200 px ahead): measure, then go to the top.
    await log.evaluate((el) => {
      el.scrollTop = 300;
    });
    const scrolled = await log.evaluate((el) => el.scrollTop);
    const at300 = (await messageOf(page, 'Line 07').boundingBox())!.y;
    await log.evaluate((el) => {
      el.scrollTop = 0;
    });
    const expected = at300 + scrolled;
    await expect(messageOf(page, 'Line 05')).toBeAttached();
    // The older page came in above: "Line 07" is where it would be at the top of the log, not pushed down by the
    // height of the new page.
    await expect
      .poll(async () => Math.abs((await messageOf(page, 'Line 07').boundingBox())!.y - expected))
      .toBeLessThanOrEqual(3);
  });
});

test('Mirek, whose request is waiting, has no Chat in the bar', async ({ page, consoleErrors }) => {
  await signInWithLink(page, 'Mirek');
  await expect(page.getByRole('link', { name: 'Chat' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Gift codes' })).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});
