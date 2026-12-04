import { describe, expect, it } from 'vitest';
import { placeTitle, type PushPlace } from '../../../src/modules/portal/push/places.ts';

const post: PushPlace = { kind: 'forum', forum: 'guides', post: 'Bear Trap', url: '/portal/chat/forum/1/2' };

describe('the title of a push in a post of a forum', () => {
  it('names the forum and the post as a channel is named', () => {
    expect(placeTitle('en', post, false, 'Vik')).toBe('Vik mentioned you in #guides · Bear Trap');
    expect(placeTitle('en', post, true, 'Vik')).toBe('Vik replied to you in #guides · Bear Trap');
    expect(placeTitle('it', post, false, 'Vik')).toBe('Vik ti ha menzionato in #guides · Bear Trap');
  });
});
