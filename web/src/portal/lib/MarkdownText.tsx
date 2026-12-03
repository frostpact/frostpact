import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { PortalNames } from '@api/portal';
import { useLanguage, useT } from '../i18n';
import { parseMarkdown, type MdNode } from './markdown';
import { isMediaUrl, mdTime } from './chatView';

/**
 * Closed, the whole content is hidden (`invisible`: no pixels, no focus, no click on a link or a mention inside, and
 * nothing for a screen reader but the label); a tap or Enter shows it.
 */
function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const t = useT();
  if (shown) return <span className="rounded bg-surface-muted px-0.5">{children}</span>;
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={t('chat.spoiler')}
      className="cursor-pointer rounded bg-ink/80 px-1"
      onClick={() => setShown(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setShown(true);
        }
      }}
    >
      <span aria-hidden="true" className="pointer-events-none invisible">
        {children}
      </span>
    </span>
  );
}

const MENTION = 'rounded bg-primary-50 px-1 font-medium text-primary dark:bg-primary/20 dark:text-accent';

/**
 * A message of Discord in the portal: the nodes of parseMarkdown as React elements (never HTML), names from the answer.
 * The parse runs once per content (it costs more than linear on long texts), not at every render.
 */
export default function Markdown({ content, names }: { content: string; names: PortalNames }) {
  const t = useT();
  const lang = useLanguage();
  const nodes = useMemo(() => parseMarkdown(content), [content]);
  // oxlint-disable-next-line react/purity -- the clock only decides what a relative time says now
  const now = new Date();
  const render = (list: MdNode[]): ReactNode => list.map((n, i) => <Fragment key={i}>{node(n)}</Fragment>);
  const node = (n: MdNode): ReactNode => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return <br />;
      case 'b':
        return <strong>{render(n.c)}</strong>;
      case 'i':
        return <em>{render(n.c)}</em>;
      case 'u':
        return <u>{render(n.c)}</u>;
      case 's':
        return <s>{render(n.c)}</s>;
      case 'spoiler':
        return <Spoiler>{render(n.c)}</Spoiler>;
      case 'code':
        return <code className="rounded bg-surface-muted px-1 font-mono text-[0.9em]">{n.v}</code>;
      case 'codeblock':
        return (
          <pre className="my-1 overflow-x-auto rounded-lg bg-surface-muted p-2 font-mono text-xs">
            <code>{n.v}</code>
          </pre>
        );
      case 'quote':
        return <blockquote className="my-1 border-l-4 border-line-strong pl-2">{render(n.c)}</blockquote>;
      case 'heading': {
        const Tag = (['h3', 'h4', 'h5'] as const)[n.level - 1]!;
        return <Tag className="mt-1 font-semibold">{render(n.c)}</Tag>;
      }
      case 'subtext':
        return <small className="block text-xs text-ink-muted">{render(n.c)}</small>;
      case 'link':
        return (
          <a
            href={n.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline dark:text-accent"
          >
            {render(n.c)}
            <span className="sr-only">{t('attribution.newTab')}</span>
          </a>
        );
      case 'user':
        return <span className={MENTION}>@{names.users[n.id] ?? t('chat.unknownUser')}</span>;
      case 'role':
        return <span className={MENTION}>@{names.roles[n.id] ?? t('chat.unknownRole')}</span>;
      case 'channel':
        return <span className={MENTION}>#{names.channels[n.id] ?? t('chat.unknownChannel')}</span>;
      case 'everyone':
      case 'here':
        return <span className={MENTION}>@{n.t}</span>;
      case 'emoji': {
        const src = `/media/e/${n.id}`;
        return isMediaUrl(src) ? (
          <img
            src={src}
            alt={`:${n.name}:`}
            title={`:${n.name}:`}
            loading="lazy"
            className="inline h-5 w-5 align-text-bottom"
          />
        ) : null;
      }
      case 'time': {
        const { iso, text } = mdTime(n.at, n.style, lang, now, `<t:${n.at}:${n.style}>`);
        return iso === null ? (
          text
        ) : (
          <time dateTime={iso} className="rounded bg-surface-muted px-1">
            {text}
          </time>
        );
      }
    }
  };
  return <>{render(nodes)}</>;
}
