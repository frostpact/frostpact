import { useContext, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MeContext } from '@admin/lib/scope';
import { isOpen, isReleased } from '@admin/routes';

/**
 * A link to a page this staff member can open; to a page not released yet, of a part of the bot that is off or of
 * the Admins, the same text without a link.
 */
export function RouteLink({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}) {
  const me = useContext(MeContext);
  const open = me === null ? isReleased(to) : isOpen(to, me);
  if (!open) return <span className={className}>{children}</span>;
  return (
    <Link to={to} className={className}>
      {children}
    </Link>
  );
}
export default RouteLink;
