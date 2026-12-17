import { describe, expect, it } from 'vitest';
import { locateQuote } from '@domain/markup';
import { proseText, quoteAt, rangeFor, spanOfRange } from './markupRanges';

function root(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.replaceChildren(el);
  return el;
}

describe('proseText', () => {
  it('reads paragraphs, line breaks and emphasis as a reader sees them', () => {
    const el = root('<p>She <em>never</em>\n said<br>it.</p><h2>Two</h2><p>  Then   the door.</p>');
    expect(proseText(el).text).toBe('She never said it. Two Then the door.');
  });

  it('a found passage becomes a page range over exactly those words', () => {
    const el = root('<p>He said no.</p><p>She said <strong>no</strong>. Then the door opened.</p>');
    const prose = proseText(el);
    const at = locateQuote(prose.text, { quote: 'said no. Then', before: 'She ', after: '' })!;
    expect(rangeFor(prose, at)!.toString()).toBe('said no. Then');
  });

  it('a selection becomes the comment\'s quote and surroundings, and finds its way back', () => {
    const el = root('<p>He said no.</p><p>She said no. Then the door opened.</p>');
    const prose = proseText(el);
    const second = el.querySelectorAll('p')[1].firstChild as Text;
    const selection = document.createRange();
    selection.setStart(second, 4);
    selection.setEnd(second, 12); // "said no."
    const span = spanOfRange(prose, selection)!;
    const quoted = quoteAt(prose, span);
    expect(quoted).toEqual({ quote: 'said no.', before: 'He said no. She ', after: ' Then the door opened.' });
    // The same words earlier in the chapter don't confuse it.
    expect(locateQuote(prose.text, quoted)).toEqual(span);
  });

  it('a selection across paragraphs is one quote with a space between them', () => {
    const el = root('<p>One two.</p><p>Three four.</p>');
    const prose = proseText(el);
    const [a, b] = Array.from(el.querySelectorAll('p')).map((p) => p.firstChild as Text);
    const selection = document.createRange();
    selection.setStart(a, 4);
    selection.setEnd(b, 5);
    expect(quoteAt(prose, spanOfRange(prose, selection)!).quote).toBe('two. Three');
  });
});
