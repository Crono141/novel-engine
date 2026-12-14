import type { StreamEvent } from '@domain/types';

/**
 * A reply's text arrives in pieces around its tool calls: "Let me re-read
 * the chapter first." … (Read) … "Having re-read it, …". Without a break the
 * pieces run together ("first.Having"). This starts text that resumes after a
 * tool call on a new paragraph, unless either side already has a line break
 * or space there.
 */
export function separateTextAcrossTools(): (event: StreamEvent) => StreamEvent {
  let lastText = '';
  let toolSinceText = false;
  return (event) => {
    if (event.type === 'toolUse') {
      if (lastText) toolSinceText = true;
      return event;
    }
    if (event.type !== 'textDelta' || !event.text) return event;
    const out = toolSinceText && !/\s$/.test(lastText) && !/^\s/.test(event.text)
      ? { ...event, text: `\n\n${event.text}` }
      : event;
    toolSinceText = false;
    lastText = out.text;
    return out;
  };
}
