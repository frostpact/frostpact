/**
 * Donation settings (/donations/settings, Admins only): the text, the links and the goal of
 * the #donations panel, saved with DonationsService as Edit donations on Discord. The rules of a link, a goal and a
 * price are the bot's: its answer says what to fix.
 */
import { useState } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import type { DonationSettings, DonationSettingsBody } from '@api/admin';
import { actionFailed, useSaveDonationSettings } from '@admin/api/mutations';
import { useDonations, useDonationSettings } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { feedback } from '@admin/store/ui';
import { ApiError } from '@shared/api/client';
import { fmtRelative } from '@shared/lib/format';
import { Input, PageHeader, Skeleton, Textarea } from '@shared/ui';
import { DonationPanelPreview } from './DonationParts';

const MAX_LINKS = 5;
interface LinkRow {
  label: string;
  url: string;
}

export default function DonationSettingsPage() {
  const query = useDonationSettings();
  if (query.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;
  // A new form when the saved panel changes (a save here, or from Discord): the key starts it again from it.
  return <SettingsForm key={JSON.stringify(query.data)} saved={query.data} />;
}

/** "20.00 EUR" → the amount and the currency of the form; '' → no goal. */
function splitGoal(text: string): { amount: string; currency: string } {
  const [amount = '', currency = 'EUR'] = text.split(' ');
  return { amount, currency };
}

function SettingsForm({ saved }: { saved: DonationSettings }) {
  const save = useSaveDonationSettings();
  const month = useDonations(null, false);
  const [description, setDescription] = useState(saved.description);
  const [costs, setCosts] = useState(saved.monthlyCosts);
  const [links, setLinks] = useState<LinkRow[]>(saved.links.map((l) => ({ ...l })));
  const start = splitGoal(saved.monthlyGoal);
  const [goal, setGoal] = useState(start.amount);
  const [currency, setCurrency] = useState(start.currency);
  const [price, setPrice] = useState(saved.coffeePrice);
  const [fields, setFields] = useState<Record<string, string>>({});

  const cleanLinks = links
    .filter((l) => l.label.trim() || l.url.trim())
    .map((l) => ({ label: l.label.trim(), url: l.url.trim() }));
  const body: DonationSettingsBody = {
    description,
    monthlyCosts: costs,
    links: cleanLinks,
    monthlyGoal: goal.trim() === '' ? '' : `${goal.trim()} ${currency.trim()}`,
    coffeePrice: price.trim(),
  };
  const dirty =
    body.description !== saved.description ||
    body.monthlyCosts !== saved.monthlyCosts ||
    JSON.stringify(cleanLinks) !== JSON.stringify(saved.links) ||
    body.monthlyGoal !== saved.monthlyGoal ||
    body.coffeePrice !== saved.coffeePrice;

  const submit = () =>
    save.mutate(body, {
      onSuccess: () => {
        setFields({});
        feedback('Donation settings saved', 'The #donations panel shows the new text, links and goal.');
      },
      onError: (err) => {
        // A field out of shape (400) under the field; a rule of the bot (422) in the toast, every line of it.
        if (err instanceof ApiError && err.fields) setFields(err.fields);
        actionFailed(err);
      },
    });
  const discard = () => {
    setDescription(saved.description);
    setCosts(saved.monthlyCosts);
    setLinks(saved.links.map((l) => ({ ...l })));
    setGoal(start.amount);
    setCurrency(start.currency);
    setPrice(saved.coffeePrice);
    setFields({});
  };
  const setLink = (i: number, patch: Partial<LinkRow>) =>
    setLinks((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(saved.kofiWebhookPath);
      feedback('Webhook path copied', saved.kofiWebhookPath, 'info');
    } catch {
      feedback('Could not copy', 'Select the path and copy it by hand.', 'warning');
    }
  };
  const stats = month.data?.month;

  return (
    <div>
      <PageHeader
        title="Donation settings"
        breadcrumb={[{ label: 'Donations', to: '/donations' }, { label: 'Settings' }]}
        subtitle="Text, links and goal of the #donations panel."
        actions={
          <>
            <button type="button" className="btn-ghost" onClick={discard} disabled={!dirty}>
              Discard changes
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={submit}
              disabled={!dirty || save.isPending}
            >
              Save
            </button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <section className="card space-y-4 p-5">
            <h2 className="font-display text-base font-semibold text-ink">Panel text</h2>
            <Textarea
              label="Description"
              rows={4}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              error={fields.description}
              hint={`${description.length}/1000`}
            />
            <Input
              label="Monthly costs"
              maxLength={500}
              value={costs}
              onChange={(e) => setCosts(e.target.value)}
              error={fields.monthlyCosts}
              placeholder="Server and translations: about 100 EUR a month"
            />
          </section>

          <section className="card space-y-3 p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-base font-semibold text-ink">Links</h2>
              <span className="text-xs text-ink-muted">
                {links.length} of {MAX_LINKS}
              </span>
            </div>
            {links.length === 0 && (
              <p className="text-sm text-ink-muted">No links. Add one so supporters know where to go.</p>
            )}
            {links.map((l, i) => (
              <div
                key={i}
                className="grid grid-cols-[1fr_auto] items-start gap-2 sm:grid-cols-[180px_1fr_auto]"
              >
                <Input
                  aria-label={`Link ${i + 1} label`}
                  placeholder="Label"
                  maxLength={80}
                  value={l.label}
                  onChange={(e) => setLink(i, { label: e.target.value })}
                  error={fields[`links.${i}.label`]}
                  className="col-span-2 sm:col-span-1"
                />
                <Input
                  aria-label={`Link ${i + 1} URL`}
                  placeholder="https://ko-fi.com/..."
                  maxLength={512}
                  value={l.url}
                  onChange={(e) => setLink(i, { url: e.target.value })}
                  error={fields[`links.${i}.url`]}
                />
                <button
                  type="button"
                  className="btn-ghost h-10 w-10 shrink-0 px-0"
                  aria-label={`Remove link ${i + 1}`}
                  onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn-outline btn-sm"
              disabled={links.length >= MAX_LINKS}
              onClick={() => setLinks((ls) => [...ls, { label: '', url: '' }])}
            >
              <Plus className="h-4 w-4" />
              {links.length >= MAX_LINKS ? 'Limit reached (5)' : 'Add link'}
            </button>
          </section>

          <section className="card space-y-4 p-5">
            <h2 className="font-display text-base font-semibold text-ink">Goal and coffee price</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid grid-cols-[1fr_96px] gap-2">
                <Input
                  label="Monthly goal"
                  inputMode="decimal"
                  placeholder="100"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  error={fields.monthlyGoal}
                  hint={goal === '' ? 'Empty = no goal.' : undefined}
                />
                <Input
                  label="Currency"
                  maxLength={3}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                />
              </div>
              <Input
                label="Ko-fi coffee price"
                inputMode="decimal"
                placeholder="5"
                maxLength={10}
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                error={fields.coffeePrice}
                hint="Between 0.50 and 1000, in the goal currency."
              />
            </div>
          </section>
        </div>

        <aside className="space-y-6">
          <section className="card p-5">
            <h2 className="mb-3 font-display text-base font-semibold text-ink">
              Preview of the #donations panel
            </h2>
            <DonationPanelPreview
              description={description}
              monthlyCosts={costs}
              links={cleanLinks}
              goal={stats?.goal ?? null}
              percent={stats?.percent ?? null}
              collected={stats?.total ?? 0}
              coffees={stats?.coffees ?? 0}
            />
            <p className="mt-2 text-xs text-ink-muted">
              The goal of the preview is the saved one, this month.
            </p>
          </section>

          <section className="card space-y-3 p-5">
            <h2 className="font-display text-base font-semibold text-ink">Ko-fi connection</h2>
            <dl className="space-y-2.5 text-[13px]">
              <div>
                <dt className="label mb-0.5">Webhook path</dt>
                <dd className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg bg-surface-muted px-2 py-1 text-xs text-ink">
                    {saved.kofiWebhookPath}
                  </code>
                  <button type="button" className="btn-outline btn-sm shrink-0" onClick={copy}>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-muted">Last payment</dt>
                <dd className="font-medium text-ink">
                  {saved.lastDonationAt ? fmtRelative(saved.lastDonationAt) : 'None yet'}
                </dd>
              </div>
            </dl>
            <p className="rounded-xl bg-accent-50 px-3 py-2 text-xs leading-relaxed text-ink">
              Reset the goal on Ko-fi on the 1st of each month: Ko-fi does not reset it by itself.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
