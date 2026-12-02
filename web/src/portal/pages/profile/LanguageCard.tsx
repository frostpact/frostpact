import { useSetLanguage } from '@portal/api/mutations';
import { setLanguage, useLanguage, useT, type PortalLanguage } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { useTheme } from '@portal/lib/theme';
import Switch from '@shared/ui/Switch';

/** Each language in its own name, so a person who cannot read the current one still finds theirs. */
const LANGUAGES: { code: PortalLanguage; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'ru', name: 'Русский' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'zh-CN', name: '简体中文' },
];

/** The language (the preferences route, applied at once) and the dark theme of this browser. */
export default function LanguageCard() {
  const t = useT();
  const language = useLanguage();
  const save = useSetLanguage();
  const { theme, setTheme } = useTheme();
  return (
    <section className="card space-y-4 p-5">
      <div>
        <label htmlFor="language" className="label">
          {t('profile.language')}
        </label>
        <select
          id="language"
          className="input"
          value={language}
          onChange={(e) => {
            const next = e.target.value as PortalLanguage;
            // The catalog first, then the save: the /me read again after it then finds the texts here.
            void setLanguage(next).then(() => save.mutate(next));
          }}
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
        <Alert className="mt-2" text={save.error ? portalErrorText(save.error, t) : undefined} />
      </div>
      <Switch
        checked={theme === 'dark'}
        onChange={(on) => setTheme(on ? 'dark' : 'light')}
        label={t('profile.theme')}
      />
    </section>
  );
}
