import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { FALLBACK_BETA } from '../../../src/adapters/claude.ts';
import { ClaudeWriter, WRITING_MAX_TOKENS } from '../../../src/adapters/claudeWriter.ts';
import type { CreateRequest, WritingCall } from '../../../src/adapters/writing.ts';

const SONNET: WritingCall = { model: 'claude-sonnet-5-5', effort: 'high' };
const HAIKU: WritingCall = { model: 'claude-haiku-5-5', effort: 'medium' };
const request: CreateRequest = {
  kind: 'create',
  language: 'English',
  title: null,
  tags: [{ id: '11', name: 'Events' }],
  tagRequired: false,
  notes: 'bear trap at 12:00 UTC',
  images: [{ mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) }],
};
const answer = {
  title: 'Bear Trap',
  tag_ids: ['11'],
  messages: ['# Bear Trap\nAt 12:00 UTC.'],
  questions: [],
};

function message(over: Record<string, unknown> = {}, text = JSON.stringify(answer)) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text },
    ],
    stop_reason: 'end_turn',
    stop_details: null,
    stop_sequence: null,
    usage: {
      input_tokens: 2000,
      output_tokens: 500,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 1700,
    },
    ...over,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'request-id': 'req_1' },
  });

function writer(answerOf: (init: RequestInit | undefined) => Promise<Response>, deadlineMs?: number) {
  const seen: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(url),
      body: JSON.parse(String(init?.body)),
      headers: new Headers(init?.headers),
    });
    return answerOf(init);
  });
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const w = new ClaudeWriter({
    apiKey: 'test-key',
    glossary: [{ term: 'Bear Trap', meaning: null }],
    logger,
    fetch: fetch as unknown as typeof globalThis.fetch,
    maxRetries: 0,
    ...(deadlineMs !== undefined && { deadlineMs }),
  });
  return { w, seen };
}

describe('ClaudeWriter', () => {
  it('sends the draft with a cached system prompt, the screenshots first and the format of a new post', async () => {
    const { w, seen } = writer(async () => json(message()));
    const result = await w.write(request, SONNET);
    expect(result).toMatchObject({
      kind: 'written',
      answer: { kind: 'create', title: 'Bear Trap', tagIds: ['11'] },
      usage: { cacheReadTokens: 1700, servedModel: 'claude-sonnet-5-5' },
    });
    const { body, url, headers } = seen[0]!;
    expect(body.max_tokens).toBe(WRITING_MAX_TOKENS);
    expect(body.system).toEqual([expect.objectContaining({ cache_control: { type: 'ephemeral' } })]);
    expect(body.output_config).toMatchObject({ effort: 'high', format: { type: 'json_schema' } });
    const [content] = body.messages as { content: { type: string }[] }[];
    expect(content!.content.map((b) => b.type)).toEqual(['image', 'text']);
    // Sonnet 5.5 asks for the server-side fallback, through the beta header.
    expect(body.fallbacks).toBe('default');
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(headers.get('anthropic-beta')).toContain(FALLBACK_BETA);
  });

  it('keeps the plain endpoint for Haiku 5.5', async () => {
    const { w, seen } = writer(async () => json(message({ model: 'claude-haiku-5-5' })));
    await w.write(request, HAIKU);
    expect(seen[0]!.body.fallbacks).toBeUndefined();
  });

  it('reads a refusal, a cut answer and an answer that is not the shape asked for', async () => {
    const refused = writer(async () =>
      json(message({ stop_reason: 'refusal', stop_details: { category: 'cyber' } })),
    );
    expect(await refused.w.write(request, SONNET)).toMatchObject({ kind: 'refused', category: 'cyber' });
    const cut = writer(async () => json(message({ stop_reason: 'max_tokens' })));
    expect(await cut.w.write(request, SONNET)).toMatchObject({ kind: 'truncated' });
    const bad = writer(async () => json(message({}, '{"title": 1}')));
    expect(await bad.w.write(request, SONNET)).toMatchObject({ kind: 'invalid' });
  });

  it('turns a rejected key into misconfigured and the deadline into unavailable', async () => {
    const key = writer(async () =>
      json({ type: 'error', error: { type: 'authentication_error', message: 'x' } }, 401),
    );
    expect(await key.w.write(request, SONNET)).toMatchObject({ kind: 'misconfigured' });
    const slow = writer(
      (init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
        ),
      20,
    );
    expect(await slow.w.write(request, SONNET)).toEqual({ kind: 'unavailable', reason: 'deadline exceeded' });
  });
});
