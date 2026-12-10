import { useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { CircleAlert, Check, Gamepad2 } from 'lucide-react';
import { Logo } from '@admin/domain';
import { brand } from '@shared/lib/brand';
import { pageMeta } from '@shared/platform';
import { PoweredBy } from '@shared/ui/PoweredBy';
import { discordLoginHref, NO_DISCORD_HINT, signInError } from './signInErrors';

const TAGLINE = 'Run your alliance from your phone.';
const BULLETS = ['Members and requests in one place', 'Attendance at a glance', 'Gift codes on autopilot'];
const dots = (step: number): React.CSSProperties => ({
  backgroundImage: 'radial-gradient(rgba(255,255,255,0.14) 1.2px, transparent 1.2px)',
  backgroundSize: `${step}px ${step}px`,
});

/** Sign in: Discord only; an error of the sign-in comes back as ?error=. */
export default function LoginPage() {
  const [params] = useSearchParams();
  const error = signInError(params.get('error'));
  const platform = pageMeta('sign-in') !== null;
  const href = discordLoginHref(params.get('returnTo'));

  return (
    <div className="grid min-h-screen bg-surface-page lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-primary p-12 text-white lg:flex xl:p-16">
        <div aria-hidden className="absolute inset-0" style={dots(26)} />
        <div
          aria-hidden
          className="absolute -left-24 bottom-0 h-96 w-96 rounded-full bg-accent/20 blur-3xl"
        />
        <div className="relative">
          <Logo variant="neg" size={30} />
        </div>
        <div className="relative max-w-lg">
          <motion.h1
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="font-display text-4xl font-extrabold leading-[1.08] tracking-tight xl:text-5xl"
          >
            {TAGLINE}
          </motion.h1>
          <ul className="mt-8 space-y-4">
            {BULLETS.map((b, i) => (
              <motion.li
                key={b}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.2 + i * 0.1 }}
                className="flex items-start gap-3 leading-relaxed text-white/85"
              >
                <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-primary">
                  <Check className="h-3 w-3" />
                </span>
                {b}
              </motion.li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-white/55">
          Staff panel for the {brand()} alliance on Whiteout Survival
        </div>
      </aside>

      <section className="flex flex-col items-center justify-center gap-6 px-4 py-10 sm:px-8 sm:py-14">
        <div className="text-center lg:hidden">
          <Logo size={28} />
          <p className="mt-2 text-sm text-ink-muted">{TAGLINE}</p>
        </div>
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="card w-full max-w-md p-6 sm:p-8"
        >
          <h2 className="font-display text-2xl font-extrabold text-primary">Sign in</h2>
          <p className="mt-1 text-sm text-ink-muted">
            Staff of the alliance (R4, R5 and Admins) sign in with their Discord account.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-3 rounded-2xl border border-danger/30 bg-danger/10 p-3 text-sm text-ink"
            >
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
              {error}
            </div>
          )}

          <a
            href={href}
            style={{ backgroundColor: '#5865F2' }}
            className="mt-6 inline-flex h-12 w-full items-center justify-center gap-2.5 rounded-xl text-[15px] font-semibold text-white transition hover:brightness-110 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          >
            <Gamepad2 className="h-5 w-5" />
            {platform ? 'Sign in' : 'Login with Discord'}
          </a>
          {!platform && <p className="mt-3 text-sm text-ink-muted">{NO_DISCORD_HINT}</p>}
        </motion.div>
        <PoweredBy />
      </section>
    </div>
  );
}
