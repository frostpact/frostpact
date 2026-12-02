import clsx from 'clsx';

/** An error announced to screen readers; it is rendered only with a text, and under what it is about. */
export function Alert({ text, className }: { text: string | undefined; className?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className={clsx('rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger', className)}>
      {text}
    </p>
  );
}
