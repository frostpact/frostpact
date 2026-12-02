import { useEffect } from 'react';
import { apiFetch } from '@shared/api/client';

export const WATCH_EVERY_MS = 60_000;

/** What the server must know: the channel while the page is on screen, nothing when it is hidden. */
export function watchValue(channelId: string, visible: boolean): string | null {
  return visible ? channelId : null;
}

/**
 * Whether leaving a channel page says "none": only when no channel page took its place (`current`) and the server
 * still has this channel (`told`). Moving to another channel says nothing: the new page says its own.
 */
export function leaveSays(current: string | null, told: string | null, leaving: string): boolean {
  return current === null && told === leaving;
}

/** The channel page on screen and the last value this tab told the server: shared by the pages of the chat. */
let current: string | null = null;
let told: string | null = null;

function say(value: string | null): void {
  told = value;
  void apiFetch<void>('/api/portal/watching', {
    method: 'PUT',
    body: { channelId: value },
    keepalive: true,
  }).catch(() => undefined);
}

/** Tells the server which channel is open: now, at every change of visibility, every minute, and null on the way out. */
export function useWatching(channelId: string): void {
  useEffect(() => {
    current = channelId;
    const update = () => say(watchValue(channelId, document.visibilityState === 'visible'));
    update();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') update();
    }, WATCH_EVERY_MS);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      if (current === channelId) current = null;
      // After the next page had its chance to mount and say its own channel.
      setTimeout(() => {
        if (leaveSays(current, told, channelId)) say(null);
      }, 0);
    };
  }, [channelId]);
}
