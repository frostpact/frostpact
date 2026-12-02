import { composerOf, discordSent, expect, openChannel, resetSeed, test } from '../fixtures';

resetSeed();

test('with a mouse Enter sends and Shift+Enter is a new line', async ({ page, request, consoleErrors }) => {
  await openChannel(page, 'elm-chat');
  const box = composerOf(page, 'elm-chat');
  await box.fill('one');
  await box.press('Shift+Enter');
  await box.pressSequentially('two');
  await expect(box).toHaveValue('one\ntwo');
  expect(await discordSent(request, 'elm-chat')).toEqual([]);
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect
    .poll(async () => (await discordSent(request, 'elm-chat')).map((m) => m.content))
    .toEqual(['one\ntwo']);
  expect(consoleErrors).toEqual([]);
});
