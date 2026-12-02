import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { motion } from 'framer-motion';
import clsx from 'clsx';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, onChange, label, description, disabled, className, ...rest },
  ref,
) {
  return (
    <div className={clsx('flex items-start gap-3', className)}>
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label && !rest['aria-label'] ? label : rest['aria-label']}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          'flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          checked ? 'justify-end bg-accent-500' : 'justify-start bg-line-strong',
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer active:scale-95',
        )}
        {...rest}
      >
        <motion.span
          layout
          transition={{ type: 'spring', stiffness: 500, damping: 32 }}
          className="block h-4 w-4 rounded-full bg-white shadow-sm"
        />
      </button>
      {(label || description) && (
        <div
          className={clsx('flex flex-col', !disabled && 'cursor-pointer')}
          onClick={() => !disabled && onChange(!checked)}
        >
          {label && <span className="text-sm font-medium leading-5 text-ink">{label}</span>}
          {description && <span className="text-xs text-ink-muted">{description}</span>}
        </div>
      )}
    </div>
  );
});

export default Switch;
