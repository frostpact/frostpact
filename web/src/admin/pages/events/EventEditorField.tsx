import type { ReactNode } from 'react';

/** Label row + control + hint. Errors are shown by the control itself. */
export function EventEditorField({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center gap-2">
        <label htmlFor={htmlFor} className="text-xs font-medium text-ink-muted">
          {label}
        </label>
      </div>
      {children}
      {hint && <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}
export default EventEditorField;
