import { Search, X } from 'lucide-react';

export interface SearchInputProps {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  /** Keyboard hint shown when the field is empty (e.g. "⌘K") */
  kbd?: string;
  className?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search…',
  kbd,
  className = '',
  autoFocus,
  'aria-label': ariaLabel,
}: SearchInputProps) {
  return (
    <div className={`relative w-full sm:w-72 ${className}`}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
      <input
        type="text"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation();
            onChange('');
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        className="input h-10 pl-9 pr-9 hover:border-line-strong"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-faint transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : kbd ? (
        <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md border border-line bg-surface-muted px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">
          {kbd}
        </kbd>
      ) : null}
    </div>
  );
}
export default SearchInput;
