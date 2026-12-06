import { describe, expect, it } from 'vitest';
import { englishName, matchLanguage } from '../../../src/modules/writing/languages.ts';

describe('matchLanguage', () => {
  it('knows a language by its code, its English name or its own name, in any case and without accents', () => {
    expect(matchLanguage('it')).toBe('it');
    expect(matchLanguage(' Italian ')).toBe('it');
    expect(matchLanguage('italiano')).toBe('it');
    expect(matchLanguage('pt-br')).toBe('pt-BR');
    expect(matchLanguage('Portugues (Brasil)')).toBe('pt-BR');
    expect(matchLanguage('简体中文')).toBe('zh-CN');
    expect(matchLanguage('Turkce')).toBe('tr');
  });

  it('does not guess', () => {
    expect(matchLanguage('')).toBeNull();
    expect(matchLanguage('Klingon')).toBeNull();
  });

  it('gives the model the English name', () => {
    expect(englishName('zh-CN')).toBe('Simplified Chinese');
    expect(englishName('pt-BR')).toBe('Brazilian Portuguese');
  });
});
