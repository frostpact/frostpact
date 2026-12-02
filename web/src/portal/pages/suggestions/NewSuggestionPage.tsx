import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { useCreateSuggestion } from '@portal/api/suggestions';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { usePortal } from '@portal/lib/session';
import { SUGGESTION_LIMITS } from '@portal/lib/suggestions';
import Button from '@shared/ui/Button';
import Input from '@shared/ui/Input';
import Switch from '@shared/ui/Switch';
import Textarea from '@shared/ui/Textarea';

/** The form of a new suggestion, anonymous if the person wants (the author is never told back by the server). */
export default function NewSuggestionPage() {
  const me = usePortal();
  if (!me.modules.suggestions) return <Navigate to="/more" replace />;
  return <NewSuggestion />;
}

function NewSuggestion() {
  const t = useT();
  const navigate = useNavigate();
  const create = useCreateSuggestion();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const ready = title.trim() !== '' && description.trim() !== '';
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1">
        <Link
          to="/suggestions"
          aria-label={t('suggestions.back')}
          className="-ml-2 grid h-11 w-11 shrink-0 place-items-center text-ink"
        >
          <ChevronLeft size={24} aria-hidden="true" />
        </Link>
        <h1 className="font-display text-xl font-bold text-primary dark:text-white">
          {t('suggestions.new')}
        </h1>
      </div>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || create.isPending) return;
          create.mutate(
            { title: title.trim(), description: description.trim(), anonymous },
            { onSuccess: (r) => navigate(`/suggestions/${encodeURIComponent(r.id)}`, { replace: true }) },
          );
        }}
      >
        <Input
          label={t('suggestions.fieldTitle')}
          value={title}
          maxLength={SUGGESTION_LIMITS.title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Textarea
          label={t('suggestions.fieldDescription')}
          value={description}
          maxLength={SUGGESTION_LIMITS.description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <Switch
          checked={anonymous}
          onChange={setAnonymous}
          label={t('suggestions.anonymous')}
          description={t('suggestions.anonymousHint')}
        />
        <p className="text-xs text-ink-muted">{t('suggestions.limit')}</p>
        <Alert text={create.isError ? portalErrorText(create.error, t) : undefined} />
        <Button type="submit" className="min-h-11 w-full" loading={create.isPending} disabled={!ready}>
          {t('suggestions.post')}
        </Button>
      </form>
    </div>
  );
}
