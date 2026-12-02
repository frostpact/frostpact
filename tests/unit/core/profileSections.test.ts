import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { ProfileSections } from '../../../src/core/profileSections.ts';
import { testIdentity } from '../../helpers/people.ts';

const logger = () => ({ warn: vi.fn() }) as unknown as Logger & { warn: ReturnType<typeof vi.fn> };

describe('ProfileSections', () => {
  it('collects the fields of every module in order, without the empty ones and the failing ones', async () => {
    const sections = new ProfileSections();
    sections.add('giftcodes', async (identityId) => ({
      name: 'Gift codes',
      value: `codes of ${identityId}`,
    }));
    sections.add('events', async () => null);
    sections.add('broken', async () => {
      throw new Error('db down');
    });
    sections.add('tickets', async () => ({ name: 'Tickets', value: '2 open' }));
    const log = logger();
    expect(await sections.fields(testIdentity('u1'), log)).toEqual([
      { name: 'Gift codes', value: `codes of ${testIdentity('u1')}` },
      { name: 'Tickets', value: '2 open' },
    ]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'broken' }),
      'could not build a profile section',
    );
  });

  it('refuses a second section for the same module', () => {
    const sections = new ProfileSections();
    sections.add('giftcodes', async () => null);
    expect(() => sections.add('giftcodes', async () => null)).toThrow(/Duplicate/);
  });
});
