import type { Hono } from 'hono';
import { safeReturnTo, type LoginMethod, type OnSubject } from '../../src/modules/admin/auth/loginMethod.ts';
import type { AdminEnv } from '../../src/modules/admin/auth/session.ts';
import { PERSONAS, type Persona } from '../int/helpers/adminEnv.ts';

/**
 * The fake sign-in of the end-to-end tests: GET /auth/test/login?as={persona}, and
 * POST /auth/test/reset to go back to the seed. It lives in tests/, which .dockerignore keeps out of the image;
 * createAdminModule never mounts it.
 */
export class TestLogin implements LoginMethod {
  readonly id = 'test';
  private readonly reset: () => Promise<void>;

  constructor(reset: () => Promise<void> = async () => {}) {
    this.reset = reset;
  }

  mount(app: Hono<AdminEnv>, onSubject: OnSubject): void {
    app.post('/auth/test/reset', async (c) => {
      await this.reset();
      return c.body(null, 204);
    });
    app.get('/auth/test/login', (c) => {
      const as = c.req.query('as') ?? '';
      if (!Object.hasOwn(PERSONAS, as)) return c.text('unknown persona', 400);
      const persona = PERSONAS[as as Persona];
      return onSubject(c, { kind: 'discord', id: persona.id }, safeReturnTo(c.req.query('returnTo')));
    });
  }
}
