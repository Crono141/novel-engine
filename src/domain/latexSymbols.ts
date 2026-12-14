/**
 * Some models (Gemma in particular) write symbols as inline LaTeX math —
 * `$\rightarrow$`, `$\times$`, `$\le$` — which the chat's Markdown renderer
 * shows literally, and which end up in the prose when an agent writes them
 * into a book file. In a novel these are symbols, not equations, so known
 * ones are turned into their Unicode characters (in the chat view, and in
 * what local models write to Markdown files).
 *
 * Conservative by design: a math span is converted only if everything in it
 * is a known command, spaces or simple characters (so `$5 and $10` and real
 * equations are left alone), and code (fenced blocks, `inline`) never changes.
 * Spans can be long: models write whole "A → B → C" flows as one span of
 * `\text{…} \rightarrow \text{…}`.
 */

const SYMBOLS: Record<string, string> = {
  // Arrows
  rightarrow: '→', to: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⇒', iff: '⇔',
  longrightarrow: '⟶', longleftarrow: '⟵', uparrow: '↑', downarrow: '↓',
  mapsto: '↦', nearrow: '↗', searrow: '↘',
  // Operators and relations
  times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', approx: '≈', sim: '∼',
  simeq: '≃', neq: '≠', ne: '≠', le: '≤', leq: '≤', ge: '≥', geq: '≥',
  ll: '≪', gg: '≫', equiv: '≡', propto: '∝', infty: '∞', circ: '∘',
  in: '∈', notin: '∉', subset: '⊂', supset: '⊃', cup: '∪', cap: '∩',
  forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', therefore: '∴', because: '∵',
  sum: '∑', prod: '∏', partial: '∂', nabla: '∇', sqrt: '√',
  // Punctuation and marks
  ldots: '…', dots: '…', cdots: '⋯', bullet: '•', star: '★', ast: '∗',
  checkmark: '✓', dagger: '†', ddagger: '‡', S: '§', P: '¶', copyright: '©',
  degree: '°', prime: '′', textbackslash: '\\', '%': '%', '&': '&', '#': '#', '$': '$', _: '_',
  // Greek
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ',
  psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

/** Spacing commands that become a plain (or no) space. */
const SPACES: Record<string, string> = { ',': ' ', ';': ' ', ':': ' ', ' ': ' ', '!': '', quad: ' ', qquad: ' ' };

/** Converts the inside of one math span, or returns null if it holds anything unknown. */
function convertMath(body: string): string | null {
  if (!body.includes('\\') && !body.includes('^')) return null; // no LaTeX at all (e.g. "$5 and $10")
  let unknown = false;
  const out = body
    .replace(/\^\s*\{?\s*\\circ\s*\}?/g, '°')
    .replace(/\\text(?:rm|bf|it)?\{([^{}]*)\}/g, '$1')
    .replace(/\\([A-Za-z]+|[,;:! %&#$_])/g, (whole, name: string) => {
      if (name in SYMBOLS) return SYMBOLS[name];
      if (name in SPACES) return SPACES[name];
      unknown = true;
      return whole;
    })
    .replace(/[{}]/g, '');
  if (unknown) return null;
  // Anything left must be plain text: letters, digits, spaces, simple punctuation.
  if (!/^[\p{L}\p{N}\s.,;:!?'"()[\]+\-=*/<>|~°…→←↔⇒⇐⇔⟶⟵↑↓↦↗↘×÷·±∓≈∼≃≠≤≥≪≫≡∝∞∘∈∉⊂⊃∪∩∀∃¬∧∨∴∵∑∏∂∇√⋯•★∗✓†‡§¶©′\\%&#$_]*$/u.test(out)) return null;
  return out.trim() === '' ? null : out;
}

/** Inline LaTeX symbols → Unicode, outside code; everything else unchanged. */
export function latexSymbolsToUnicode(markdown: string): string {
  if (!markdown || (!markdown.includes('$') && !markdown.includes('\\('))) return markdown;
  // Odd entries are code (fenced blocks, then inline code spans) and stay as written.
  const parts = markdown.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part
        // Degrees right after a number ("90$^\circ$") — the $ follows a digit, so handle it first.
        .replace(/\$\s*\^\s*\{?\s*\\circ\s*\}?\s*\$/g, '°')
        .replace(/\$\$([^$]{1,400}?)\$\$/g, (whole, body: string) => convertMath(body) ?? whole)
        .replace(/(?<![\\$\w])\$(?!\s)([^$\n]{1,400}?)(?<!\s)\$(?![\w$])/g, (whole, body: string) => convertMath(body) ?? whole)
        .replace(/\\\((.{1,400}?)\\\)/g, (whole, body: string) => convertMath(body) ?? whole);
    })
    .join('');
}
