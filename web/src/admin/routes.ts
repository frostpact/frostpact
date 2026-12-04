import type { Me } from '@api/admin';

/** A part of the bot a page needs: with it off the page answers 404 on the server and is hidden here. */
export type RouteModule = keyof Me['modules'];

/** The routes of the staff area that exist in this release: each PR adds its own. */
export interface RouteDef {
  path: string;
  title: string;
  adminOnly: boolean;
  nav: boolean;
  module?: RouteModule;
}

export const ROUTES: RouteDef[] = [
  { path: '/overview', title: 'Overview', adminOnly: false, nav: true },
  { path: '/members', title: 'Members', adminOnly: false, nav: true },
  { path: '/members/add', title: 'Add member', adminOnly: false, nav: false },
  { path: '/members/:id', title: 'Member', adminOnly: false, nav: false },
  { path: '/diplomats', title: 'Diplomats', adminOnly: false, nav: true },
  { path: '/requests', title: 'Requests', adminOnly: false, nav: true },
  { path: '/events', title: 'Events', adminOnly: false, nav: true, module: 'events' },
  { path: '/events/new', title: 'New event', adminOnly: false, nav: false, module: 'events' },
  { path: '/events/:id', title: 'Event', adminOnly: false, nav: false, module: 'events' },
  { path: '/events/:id/edit', title: 'Edit event', adminOnly: false, nav: false, module: 'events' },
  {
    path: '/events/:id/occurrences/:occurrenceId',
    title: 'Occurrence',
    adminOnly: false,
    nav: false,
    module: 'events',
  },
  { path: '/attendance', title: 'Attendance', adminOnly: false, nav: true, module: 'events' },
  { path: '/gift-codes', title: 'Gift codes', adminOnly: false, nav: true, module: 'giftcodes' },
  { path: '/gift-codes/:code', title: 'Gift code', adminOnly: false, nav: false, module: 'giftcodes' },
  { path: '/donations', title: 'Donations', adminOnly: true, nav: true, module: 'donations' },
  {
    path: '/donations/settings',
    title: 'Donation settings',
    adminOnly: true,
    nav: false,
    module: 'donations',
  },
  { path: '/alliances', title: 'Alliances', adminOnly: true, nav: true },
  { path: '/portal-channels', title: 'Portal channels', adminOnly: true, nav: true, module: 'chat' },
  { path: '/ai-usage', title: 'AI usage', adminOnly: true, nav: true, module: 'ai' },
  { path: '/activity', title: 'Activity', adminOnly: false, nav: true },
  { path: '/settings', title: 'Settings', adminOnly: false, nav: true },
  { path: '/settings/ai', title: 'AI settings', adminOnly: true, nav: false, module: 'ai' },
  { path: '/login', title: 'Sign in', adminOnly: false, nav: false },
];

/** Builds a concrete path: to('/members/:id', { id: '123' }) -> '/members/123' */
export const to = (path: string, params: Record<string, string> = {}) =>
  path.replace(/:([a-zA-Z]+)/g, (_, k: string) => encodeURIComponent(params[k] ?? ''));

const pattern = (path: string) => new RegExp(`^${path.replace(/:[a-zA-Z]+/g, '[^/]+')}$`);

/** The route of a path; undefined: a page not released yet. */
export function routeOf(path: string): RouteDef | undefined {
  const bare = path.split('?')[0] ?? path;
  return ROUTES.find((r) => pattern(r.path).test(bare));
}

/** A page of this release: links to the others are plain text until their PR. */
export function isReleased(path: string): boolean {
  return routeOf(path) !== undefined;
}

/**
 * A page this staff member can open: released, of a part of the bot
 * that is on (me.modules), and for the Admins when it is theirs. Menu, bottom tabs, palette and links follow it.
 */
export function isOpen(path: string, me: Pick<Me, 'role' | 'modules'>): boolean {
  const route = routeOf(path);
  if (!route) return false;
  if (route.adminOnly && me.role !== 'admin') return false;
  return route.module === undefined || me.modules[route.module];
}
