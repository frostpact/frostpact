import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, Check, Minus } from 'lucide-react';
import clsx from 'clsx';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  label?: string;
  hint?: string;
  error?: string;
  indeterminate?: boolean;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, hint, error, indeterminate = false, className, id, checked, defaultChecked, onChange, ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const inner = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inner.current as HTMLInputElement);
  const [internal, setInternal] = useState(!!defaultChecked);
  const isOn = checked !== undefined ? !!checked : internal;
  const filled = isOn || indeterminate;

  useEffect(() => {
    if (inner.current) inner.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    setInternal(e.target.checked);
    onChange?.(e);
  };

  return (
    <div className={className}>
      <label
        htmlFor={inputId}
        className={clsx(
          'group inline-flex items-start gap-2.5',
          rest.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
        )}
      >
        <span className="relative mt-px inline-flex h-[18px] w-[18px] shrink-0">
          <input
            ref={inner}
            id={inputId}
            type="checkbox"
            checked={checked}
            defaultChecked={defaultChecked}
            onChange={handleChange}
            aria-invalid={error ? true : undefined}
            className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-[inherit] opacity-0"
            {...rest}
          />
          <span
            aria-hidden
            className={clsx(
              'flex h-[18px] w-[18px] items-center justify-center rounded-md border text-primary transition',
              'peer-focus-visible:ring-2 peer-focus-visible:ring-accent/60',
              filled ? 'border-accent-500 bg-accent' : 'bg-surface group-hover:border-accent-500',
              !filled && (error ? 'border-danger' : 'border-line-strong'),
            )}
          >
            <AnimatePresence initial={false}>
              {filled && (
                <motion.span
                  key={indeterminate ? 'i' : 'c'}
                  initial={{ opacity: 0, scale: 0.5 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.5 }}
                  transition={{ duration: 0.15 }}
                  className="flex"
                >
                  {indeterminate ? (
                    <Minus className="h-3 w-3" strokeWidth={3} />
                  ) : (
                    <Check className="h-3 w-3" strokeWidth={3} />
                  )}
                </motion.span>
              )}
            </AnimatePresence>
          </span>
        </span>
        {(label || hint) && (
          <span className="flex flex-col">
            {label && <span className="text-sm leading-[18px] text-ink">{label}</span>}
            {hint && <span className="mt-0.5 text-xs text-ink-muted">{hint}</span>}
          </span>
        )}
      </label>
      {error && (
        <p className="mt-1.5 flex items-center gap-1 text-xs text-danger">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
});

export default Checkbox;
