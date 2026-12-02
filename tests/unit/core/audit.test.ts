import { describe, expect, it } from 'vitest';
import { formatAudit } from '../../../src/core/audit.ts';
import { testIdentity } from '../../helpers/people.ts';

describe('formatAudit', () => {
  it('names the actor as given and lists details', () => {
    expect(
      formatAudit(
        { actorId: testIdentity('u1'), action: 'alliance.add', target: 'ELM', details: { state: 1234 } },
        '<@42>',
      ),
    ).toBe('📝 **alliance.add** by <@42> → ELM (state: 1234)');
  });
  it('names the system actor without a mention', () => {
    expect(formatAudit({ actorId: null, action: 'temp.archive', target: '#svs' }, 'system')).toBe(
      '📝 **temp.archive** by system → #svs',
    );
  });
  it('shows text details as plain text: no markdown, no masked links', () => {
    expect(
      formatAudit(
        {
          actorId: testIdentity('u1'),
          action: 'ticket.close',
          target: '#ticket-7',
          details: { reason: '**spam** [here](https://e.vil)', count: 2 },
        },
        '<@42>',
      ),
    ).toBe(
      '📝 **ticket.close** by <@42> → #ticket-7 (reason: \\*\\*spam\\*\\* \\[here](https://e.vil), count: 2)',
    );
  });
});
