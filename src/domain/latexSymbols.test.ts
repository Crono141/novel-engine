import { describe, expect, it } from 'vitest';
import { latexSymbolsToUnicode as conv } from './latexSymbols';

describe('latexSymbolsToUnicode', () => {
  it('turns the arrows Gemma writes into real arrows', () => {
    expect(conv('Act one $\\rightarrow$ act two')).toBe('Act one → act two');
    expect(conv('A $\\to$ B $\\Rightarrow$ C')).toBe('A → B ⇒ C');
    expect(conv('Grief \\(\\rightarrow\\) acceptance')).toBe('Grief → acceptance');
  });

  it('converts common symbols, spacing and degrees', () => {
    expect(conv('3 $\\times$ 4, $x \\le 7$, $\\approx$ 90$^\\circ$')).toBe('3 × 4, x ≤ 7, ≈ 90°');
    expect(conv('$\\alpha$ and $\\Omega$')).toBe('α and Ω');
    expect(conv('$5\\,\\text{km}$')).toBe('5 km');
    expect(conv('$$\\checkmark$$ done')).toBe('✓ done');
  });

  it('leaves money and plain dollar signs alone', () => {
    expect(conv('It costs $5 and $10 later.')).toBe('It costs $5 and $10 later.');
    expect(conv('Price: $20.')).toBe('Price: $20.');
  });

  it('leaves real equations and unknown commands alone', () => {
    expect(conv('$\\frac{a}{b}$')).toBe('$\\frac{a}{b}$');
    expect(conv('$\\int_0^1 f(x)\\,dx$')).toBe('$\\int_0^1 f(x)\\,dx$');
  });

  it('never touches code', () => {
    expect(conv('Use `$\\rightarrow$` here')).toBe('Use `$\\rightarrow$` here');
    expect(conv('```\n$\\rightarrow$\n```\nthen $\\rightarrow$')).toBe('```\n$\\rightarrow$\n```\nthen →');
  });

  it('returns text without any math unchanged', () => {
    const text = 'Chapter Seven — the burger. No math here.';
    expect(conv(text)).toBe(text);
  });
});
