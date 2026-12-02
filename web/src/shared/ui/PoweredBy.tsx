import clsx from 'clsx';
import { EXTERNAL, LICENSE_URL, PROJECT_URL, SOURCE_URL } from '@shared/lib/project';

interface Props {
  /** The texts of the notice; the portal gives them in the language of the member. `poweredBy` and `newTab` carry their own spacing. */
  poweredBy?: string;
  source?: string;
  license?: string;
  /** Said to a screen reader after each link, which opens in a new tab. */
  newTab?: string;
  className?: string;
}

const LINK =
  'underline underline-offset-2 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 rounded-sm';

/**
 * "Powered by Frostpact · Source code · License": the notice every installation keeps (NOTICE, AGPL section 7(b)) with the
 * link to the source code (section 13). It names the project, never the installation: not BRAND_NAME.
 * text-ink/70 keeps 4.5:1 on the white and the page background of the light theme (text-ink-muted does not).
 */
export function PoweredBy({
  poweredBy = 'Powered by ',
  source = 'Source code',
  license = 'AGPL-3.0',
  newTab = ' (opens in a new tab)',
  className,
}: Props) {
  const hidden = <span className="sr-only">{newTab}</span>;
  return (
    <p className={clsx('text-[11px] text-ink/70', className)}>
      {poweredBy}
      <a href={PROJECT_URL} {...EXTERNAL} className={clsx(LINK, 'font-semibold text-ink')}>
        Frostpact{hidden}
      </a>
      {' · '}
      <a href={SOURCE_URL} {...EXTERNAL} className={LINK}>
        {source}
        {hidden}
      </a>
      {' · '}
      <a href={LICENSE_URL} {...EXTERNAL} className={LINK}>
        {license}
        {hidden}
      </a>
    </p>
  );
}

export default PoweredBy;
