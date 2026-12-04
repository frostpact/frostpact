import type { AiSettingsInfo } from '@api/admin';
import { expect, signIn, test } from './fixtures';

/** The Admin picks the model of the translations and reads what the AI costs. */
test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  await page.close();
  await request.post('/auth/test/reset');
});

const settingsOf = async (page: import('@playwright/test').Page) =>
  (await (await page.request.get('/api/admin/ai/settings')).json()) as AiSettingsInfo;

test('the Admin picks the model of the translations, sees it in Activity and goes back to the environment', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'root', '/admin/settings');
  await page.getByRole('link', { name: 'AI settings' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'AI settings', level: 1 })).toBeVisible();
  const card = page.getByRole('region', { name: 'Translation' });
  const model = card.getByLabel('Model');
  await expect(model).toHaveValue('claude-haiku-5-5');
  await expect(card.getByText('From the environment.')).toHaveCount(4);

  await model.selectOption('claude-sonnet-5-5');
  await expect(card.getByText(/A typical request costs about .* with Claude Sonnet 5\.5/)).toBeVisible();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('AI settings saved')).toBeVisible();
  const reset = card.getByRole('button', { name: 'Reset the model to the environment (Claude Haiku 5.5)' });
  await expect(reset).toBeVisible();
  expect((await settingsOf(page)).features[0]?.model).toEqual({
    value: 'claude-sonnet-5-5',
    env: 'claude-haiku-5-5',
    saved: 'claude-sonnet-5-5',
  });

  await page.goto('/admin/activity');
  await expect(page.getByText('changed the AI settings of the translations')).toBeVisible();

  await page.goto('/admin/settings/ai');
  await reset.click();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('AI settings saved')).toBeVisible();
  await expect(model).toHaveValue('claude-haiku-5-5');
  await expect(card.getByText('From the environment.')).toHaveCount(4);
  expect((await settingsOf(page)).features[0]?.model.saved).toBeNull();
  expect(consoleErrors).toEqual([]);
});

test('AI usage shows the month against the budget, the charts with their data and the CSV of the period', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'root', '/admin/ai-usage');
  await expect(page.getByRole('main').getByRole('heading', { name: 'AI usage', level: 1 })).toBeVisible();
  const tile = page.getByRole('region', { name: 'Translation this month' });
  await expect(tile.getByText('$0.42', { exact: true })).toBeVisible();
  await expect(tile.getByText('of $20.00 budget')).toBeVisible();
  await expect(tile.getByRole('progressbar', { name: 'Translation budget used' })).toHaveAttribute(
    'aria-valuenow',
    '2',
  );

  const show = page.getByRole('button', { name: /data of Spend per day/ });
  await show.click();
  await expect(show).toHaveAttribute('aria-expanded', 'true');
  // The header and one row for each of the 30 days.
  await expect(page.getByRole('region', { name: 'Data of Spend per day' }).getByRole('row')).toHaveCount(31);
  await expect(page.getByRole('region', { name: 'By feature and model, table' })).toContainText(
    'Claude Haiku 5.5',
  );

  await page.getByRole('tab', { name: '365 days' }).click();
  await expect(page.getByRole('heading', { name: 'Spend per week' })).toBeVisible();

  const href = await page.getByRole('link', { name: 'Download CSV' }).getAttribute('href');
  expect(href).toMatch(/^\/api\/admin\/ai\/usage\.csv\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
  const csv = await page.request.get(href ?? '');
  expect(csv.headers()['content-type']).toContain('text/csv');
  const [header, ...rows] = (await csv.text()).replace(/^﻿/, '').split('\r\n');
  expect(header).toBe(
    'id,at_utc,feature,model,served_model,effort,identity_id,outcome,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,duration_ms,details',
  );
  expect(rows.filter((r) => r !== '')).toHaveLength(4);
  expect(consoleErrors).toEqual([]);
});
