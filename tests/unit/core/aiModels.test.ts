import { describe, expect, it } from 'vitest';
import {
  acceptsEffort,
  AI_MODELS,
  attemptUsd,
  DEFAULT_TRANSLATE_EFFORT,
  DEFAULT_TRANSLATE_MODEL,
  EFFORTS,
  isEffort,
  isModelId,
  modelInfo,
  modelOf,
  pricesOf,
  type AiModel,
} from '../../../src/core/ai/models.ts';

const million = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };

describe('the models of the AI features', () => {
  it('lists Haiku 5.5, Sonnet 5.5 and Opus 5.5, with every effort and the default of the API', () => {
    expect(AI_MODELS.map((m) => [m.id, m.name, m.defaultEffort, m.serverFallback])).toEqual([
      ['claude-haiku-5-5', 'Claude Haiku 5.5', 'medium', false],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 'high', true],
      ['claude-opus-5-5', 'Claude Opus 5.5', 'medium', true],
    ]);
    for (const m of AI_MODELS) expect(m.efforts).toEqual(EFFORTS);
    expect(EFFORTS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('prices input, output and the prompt cache per million tokens', () => {
    const at = (id: string) =>
      attemptUsd(pricesOf(id) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, million);
    expect(at('claude-haiku-5-5')).toBeCloseTo(0.6, 10);
    expect(at('claude-sonnet-5-5')).toBeCloseTo(12, 10);
    expect(at('claude-opus-5-5')).toBeCloseTo(24, 10);
    const cache = { input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    expect(attemptUsd(modelInfo('claude-haiku-5-5').prices, cache)).toBeCloseTo(0.135, 10);
    expect(attemptUsd(modelInfo('claude-sonnet-5-5').prices, cache)).toBeCloseTo(2.6, 10);
    expect(attemptUsd(modelInfo('claude-opus-5-5').prices, cache)).toBeCloseTo(5.2, 10);
  });

  it('prices the models a server-side fallback answers with, and knows no other one', () => {
    expect(pricesOf('claude-sonnet-5')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 });
    expect(pricesOf('claude-opus-5')).toEqual({ input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 });
    expect(pricesOf('claude-opus-4-8')).toEqual({ input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 });
    expect(pricesOf('claude-unknown')).toBeNull();
    expect(modelOf('claude-sonnet-5')).toBeNull();
  });

  it('tells a model id and an effort apart from any text, and the efforts a model accepts', () => {
    expect(isModelId('claude-opus-5-5')).toBe(true);
    expect(isModelId('gpt')).toBe(false);
    expect(isEffort('xhigh')).toBe(true);
    expect(isEffort('turbo')).toBe(false);
    const small: AiModel = { ...modelInfo('claude-haiku-5-5'), efforts: ['low', 'medium'] };
    expect(acceptsEffort(small, 'medium')).toBe(true);
    expect(acceptsEffort(small, 'max')).toBe(false);
    expect(modelOf('claude-haiku-5-5', [small])).toBe(small);
  });

  it('keeps the translation on Haiku 5.5 with effort low by default', () => {
    expect(DEFAULT_TRANSLATE_MODEL).toBe('claude-haiku-5-5');
    expect(DEFAULT_TRANSLATE_EFFORT).toBe('low');
  });
});
