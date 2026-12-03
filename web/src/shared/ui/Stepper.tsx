import { Check } from 'lucide-react';
import clsx from 'clsx';

interface StepperStep {
  key: string;
  label: string;
  done?: boolean;
  description?: string;
}
export interface StepperProps {
  steps: StepperStep[];
  current: number;
  onStep?: (i: number) => void;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

function Dot({ i, done, active }: { i: number; done: boolean; active: boolean }) {
  // The number is decorative: the list says the position, aria-current the step on screen.
  return (
    <span
      aria-hidden
      className={clsx(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-all duration-200',
        done
          ? 'bg-accent text-primary'
          : active
            ? 'bg-surface text-primary ring-2 ring-primary'
            : 'border border-line-strong bg-surface text-ink-faint',
      )}
    >
      {done ? <Check className="h-4 w-4" strokeWidth={3} /> : i + 1}
    </span>
  );
}

/** Horizontal (numbered circles) or vertical (wizard) stepper. */
export function Stepper({ steps, current, onStep, orientation = 'horizontal', className }: StepperProps) {
  const isDone = (s: StepperStep, i: number) => s.done ?? i < current;
  if (orientation === 'vertical') {
    return (
      <ol className={clsx('flex flex-col', className)}>
        {steps.map((s, i) => {
          const done = isDone(s, i),
            active = i === current;
          return (
            <li key={s.key} className="relative">
              {i < steps.length - 1 && (
                <span
                  aria-hidden
                  className={clsx(
                    'absolute left-4 top-9 -ml-px h-[calc(100%-28px)] w-0.5',
                    done ? 'bg-accent' : 'bg-line',
                  )}
                />
              )}
              <button
                type="button"
                onClick={() => onStep?.(i)}
                disabled={!onStep}
                aria-current={active ? 'step' : undefined}
                className="group relative flex w-full items-start gap-3 rounded-xl p-1.5 pb-5 text-left transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none"
              >
                <Dot i={i} done={done} active={active} />
                <span className="min-w-0 pt-1">
                  <span
                    className={clsx(
                      'block text-sm',
                      active ? 'font-semibold text-ink' : done ? 'font-medium text-ink' : 'text-ink-muted',
                    )}
                  >
                    {s.label}
                  </span>
                  {s.description && (
                    <span className="mt-0.5 block text-xs text-ink-muted">{s.description}</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <ol className={clsx('flex w-full items-center', className)}>
      {steps.map((s, i) => {
        const done = isDone(s, i),
          active = i === current;
        return (
          <li key={s.key} className={clsx('flex items-center', i < steps.length - 1 && 'flex-1')}>
            <button
              type="button"
              onClick={() => onStep?.(i)}
              disabled={!onStep}
              aria-current={active ? 'step' : undefined}
              className="flex items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none"
            >
              <Dot i={i} done={done} active={active} />
              <span
                className={clsx(
                  'whitespace-nowrap text-[13px]',
                  // Below sm only the current label shows; the others name their button for a screen reader.
                  active ? 'inline font-semibold text-ink' : 'sr-only font-medium sm:not-sr-only sm:inline',
                  !active && (done ? 'text-ink' : 'text-ink-muted'),
                )}
              >
                {s.label}
              </span>
            </button>
            {i < steps.length - 1 && (
              <span
                aria-hidden
                className={clsx(
                  'mx-1.5 sm:mx-3 h-0.5 min-w-2 sm:min-w-4 flex-1 rounded-full transition-colors',
                  done ? 'bg-accent' : 'bg-line',
                )}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}
export default Stepper;
