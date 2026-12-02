import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectLive, type EventSourceLike } from '@shared/api/live';

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

class FakeSource implements EventSourceLike {
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  closed = false;
  readyState = CONNECTING;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = CLOSED;
  }
  emit(type: string, data: string) {
    for (const l of this.listeners.get(type) ?? []) l(new MessageEvent(type, { data }));
  }
  /** The stream is up (a 200 text/event-stream). */
  opened() {
    this.readyState = OPEN;
    this.emit('open', '');
  }
  /** The browser gave up: an HTTP error (a 502 while the bot restarts) closes an EventSource for good. */
  failed() {
    this.readyState = CLOSED;
    this.emit('error', '');
  }
  /** A dropped connection the browser reconnects by itself. */
  dropped() {
    this.readyState = CONNECTING;
    this.emit('error', '');
  }
}

function connect(extra: Partial<Parameters<typeof connectLive>[0]> = {}) {
  const sources: FakeSource[] = [];
  const onInvalidate = vi.fn();
  const onSignedOut = vi.fn();
  const onClosed = vi.fn();
  const onReconnected = vi.fn();
  const close = connectLive({
    url: '/api/admin/stream',
    onInvalidate,
    onSignedOut,
    onClosed,
    onReconnected,
    ...extra,
    open: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
  });
  const source = sources[0];
  if (!source) throw new Error('not opened');
  const last = () => sources.at(-1) as FakeSource;
  return { source, sources, last, onInvalidate, onSignedOut, onClosed, onReconnected, close };
}

afterEach(() => vi.useRealTimers());

describe('connectLive', () => {
  it('opens the stream of the area and passes the groups of each invalidate on', () => {
    const { source, onInvalidate } = connect();
    expect(source.url).toBe('/api/admin/stream');
    source.emit('invalidate', '{"groups":["members","overview"]}');
    expect(onInvalidate).toHaveBeenCalledWith(['members', 'overview']);
  });

  it('ignores a message it does not understand', () => {
    const { source, onInvalidate } = connect();
    source.emit('invalidate', 'not json');
    source.emit('invalidate', '{"groups":[]}');
    expect(onInvalidate).not.toHaveBeenCalled();
  });

  it('closes and signs out on signed_out', () => {
    const { source, onSignedOut } = connect();
    source.emit('signed_out', '{}');
    expect(source.closed).toBe(true);
    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it('closes when the page leaves', () => {
    const { source, close } = connect();
    close();
    expect(source.closed).toBe(true);
  });
});

describe('connectLive after the stream closed for good', () => {
  it('opens it again after 5 s, then waits twice as long each time up to 30 s', async () => {
    vi.useFakeTimers();
    const { sources, last } = connect();
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      last().failed();
      const before = sources.length;
      let waited = 0;
      while (sources.length === before) {
        await vi.advanceTimersByTimeAsync(1000);
        waited += 1000;
        if (waited > 60_000) throw new Error('never reopened');
      }
      waits.push(waited);
    }
    expect(waits).toEqual([5000, 10_000, 20_000, 30_000, 30_000, 30_000]);
    expect(sources.at(-1)?.url).toBe('/api/admin/stream');
  });

  it('starts again from 5 s once a stream opens or a message arrives', async () => {
    vi.useFakeTimers();
    const { sources, last, onInvalidate } = connect();
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    last().failed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sources).toHaveLength(3);
    last().opened();
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sources).toHaveLength(4);
    last().failed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sources).toHaveLength(5);
    last().emit('invalidate', '{"groups":["overview"]}');
    expect(onInvalidate).toHaveBeenCalledWith(['overview']);
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sources).toHaveLength(6);
  });

  it('leaves a dropped connection to the browser, which reconnects by itself', async () => {
    vi.useFakeTimers();
    const { sources, source } = connect();
    source.dropped();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sources).toHaveLength(1);
  });

  it('never opens it again after signed_out or once the page left', async () => {
    vi.useFakeTimers();
    const signedOut = connect();
    signedOut.source.emit('signed_out', '{}');
    signedOut.source.failed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signedOut.sources).toHaveLength(1);

    const left = connect();
    left.source.failed();
    left.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(left.sources).toHaveLength(1);
  });
});

describe('connectLive and the session', () => {
  it('says when the stream closed for good, not when the browser reconnects by itself', () => {
    const { source, onClosed } = connect();
    source.dropped();
    expect(onClosed).not.toHaveBeenCalled();
    source.failed();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it('says it is back after a drop or a reopen, never on the first open', async () => {
    vi.useFakeTimers();
    const { source, last, onReconnected } = connect();
    source.opened();
    expect(onReconnected).not.toHaveBeenCalled();
    source.dropped();
    source.opened();
    expect(onReconnected).toHaveBeenCalledTimes(1);
    source.failed();
    await vi.advanceTimersByTimeAsync(5000);
    last().opened();
    expect(onReconnected).toHaveBeenCalledTimes(2);
    last().emit('invalidate', '{"groups":["members"]}');
    last().opened();
    expect(onReconnected).toHaveBeenCalledTimes(2);
  });

  it('says nothing more after signed_out', () => {
    const { source, onClosed } = connect();
    source.emit('signed_out', '{}');
    source.failed();
    expect(onClosed).not.toHaveBeenCalled();
  });
});

describe('connectLive with named events and a url that changes', () => {
  it('gives the data and the last event id of a named event to its handler', () => {
    const message = vi.fn();
    const { source } = connect({ events: { 'chat.message': message } });
    const listener = source.listeners.get('chat.message')?.[0];
    listener?.(new MessageEvent('chat.message', { data: '{"a":1}', lastEventId: '42' }));
    expect(message).toHaveBeenCalledWith('{"a":1}', '42');
  });

  it('asks the url again at every open, so a reopen can carry ?after=', async () => {
    vi.useFakeTimers();
    let after = 0;
    const { sources, last } = connect({ url: () => `/api/portal/stream?after=${after}` });
    expect(sources[0]?.url).toBe('/api/portal/stream?after=0');
    after = 7;
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(last().url).toBe('/api/portal/stream?after=7');
  });

  it('waits longer after each refusal (a 429 closes the stream for good) and starts over after a named event', async () => {
    vi.useFakeTimers();
    const { sources, last } = connect({ events: { 'chat.message': () => {} } });
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    last().failed();
    await vi.advanceTimersByTimeAsync(9000);
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sources).toHaveLength(3);
    last().listeners.get('chat.message')?.[0]?.(new MessageEvent('chat.message', { data: '{}' }));
    last().failed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sources).toHaveLength(4);
  });
});
