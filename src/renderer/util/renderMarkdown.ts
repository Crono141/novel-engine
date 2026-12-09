import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { pandocMarkdown } from '../editor/pandocMarkdown';

// Shared options — matches the existing call sites (gfm + line breaks), plus
// Pandoc's bracketed spans (underline) and fenced divs (alignment).
marked.setOptions({ gfm: true, breaks: true, async: false });
marked.use(pandocMarkdown);

/** Render untrusted markdown to sanitized, inert HTML for dangerouslySetInnerHTML. */
export function renderMarkdown(source: string): string {
  const rawHtml = marked.parse(source ?? '') as string;
  return DOMPurify.sanitize(rawHtml, { USE_PROFILES: { html: true } });
}
