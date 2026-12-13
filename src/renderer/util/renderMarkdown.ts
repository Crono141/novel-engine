import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { pandocMarkdown } from '../editor/pandocMarkdown';
import { latexSymbolsToUnicode } from '@domain/latexSymbols';

// Shared options — matches the existing call sites (gfm + line breaks), plus
// Pandoc's bracketed spans (underline) and fenced divs (alignment).
marked.setOptions({ gfm: true, breaks: true, async: false });
marked.use(pandocMarkdown);

/** Render untrusted markdown to sanitized, inert HTML for dangerouslySetInnerHTML. */
export function renderMarkdown(source: string): string {
  const rawHtml = marked.parse(source ?? '') as string;
  return DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } });
}

/**
 * Render an agent's chat reply: like renderMarkdown, but symbols some models
 * write as LaTeX (`$\rightarrow$`) become their characters (→). Chat only —
 * manuscript files are shown exactly as written.
 */
export function renderChatMarkdown(source: string): string {
  return renderMarkdown(latexSymbolsToUnicode(source ?? ''));
}
