/**
 * A reply's transcript: what passed between the app and a local model while
 * it worked — its messages, the tool calls it made and what each returned —
 * kept with the reply and sent back as it happened in later turns.
 *
 * Without it, a later turn saw only the reply's words and a summary of its
 * edits rebuilt from the change record (shortened text, "Successfully edited",
 * failures that stayed failures). The model couldn't tell what it had done
 * and went back to redo it. With it, the model sees its own work as it was.
 *
 * What's kept is trimmed for later turns: what a Read returned is left out
 * (the file has likely changed since; the model reads it again), as is the
 * text of a whole-file Write. Edits are kept whole — they are the record of
 * what changed.
 */

export type TranscriptToolCall = { id: string; name: string; arguments: Record<string, unknown> };

export type TranscriptEntry =
  /** The model's message: its words, and the tool calls it made in it. */
  | { role: 'assistant'; content: string; toolCalls?: TranscriptToolCall[] }
  /** What a tool call returned. */
  | { role: 'tool'; toolCallId: string; name: string; content: string }
  /** A note the app sent during the reply (an edit check, a request to go on). */
  | { role: 'user'; content: string };

/** Tool results up to this long are kept as they are. */
const KEEP_RESULT_CHARS = 600;
/** Longer results (other than Reads) keep this much of their start. */
const CLIP_RESULT_CHARS = 400;
/** An Edit's old or new text past this is shortened (it's rare: edits are passages). */
const KEEP_EDIT_TEXT_CHARS = 4000;

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const pathOf = (args: Record<string, unknown>): string => {
  const p = args.file_path ?? args.path ?? args.file;
  return typeof p === 'string' ? p : 'the file';
};

/** Why a Read's result is left out, in its place. */
export function readLeftOut(path: string, text: string): string {
  return `[What \`${path}\` said then (${words(text).toLocaleString()} words) is left out here: it may have changed since. Read it again for the current text.]`;
}

function trimArguments(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (name === 'Write' && typeof args.content === 'string' && args.content.length > KEEP_RESULT_CHARS) {
    return { ...args, content: `[${words(args.content).toLocaleString()} words, left out here. Read \`${pathOf(args)}\` for the current text.]` };
  }
  if (name === 'Edit') {
    const out: Record<string, unknown> = { ...args };
    for (const [key, value] of Object.entries(args)) {
      if (typeof value === 'string' && value.length > KEEP_EDIT_TEXT_CHARS) {
        out[key] = `${value.slice(0, KEEP_EDIT_TEXT_CHARS - 600)} […] ${value.slice(-500)}`;
      }
    }
    return out;
  }
  return args;
}

function trimResult(name: string, content: string, args: Record<string, unknown> | undefined): string {
  if (content.length <= KEEP_RESULT_CHARS) return content;
  if (name === 'Read') return readLeftOut(args ? pathOf(args) : 'the file', content);
  return `${content.slice(0, CLIP_RESULT_CHARS).trimEnd()}\n[…the rest of this result is left out here.]`;
}

/** The transcript as it is kept for later turns (see the module comment). */
export function forLaterTurns(entries: TranscriptEntry[]): TranscriptEntry[] {
  const callArgs = new Map<string, Record<string, unknown>>();
  return entries.map((entry) => {
    if (entry.role === 'assistant' && entry.toolCalls?.length) {
      for (const call of entry.toolCalls) callArgs.set(call.id, call.arguments);
      return { ...entry, toolCalls: entry.toolCalls.map((call) => ({ ...call, arguments: trimArguments(call.name, call.arguments) })) };
    }
    if (entry.role === 'tool') {
      return { ...entry, content: trimResult(entry.name, entry.content, callArgs.get(entry.toolCallId)) };
    }
    return entry;
  });
}

/** Roughly how much text a transcript puts in front of the model (for sizing). */
export function transcriptText(entries: TranscriptEntry[]): string {
  return entries.map((entry) => {
    if (entry.role === 'assistant') {
      return entry.content + (entry.toolCalls ?? []).map((call) => call.name + JSON.stringify(call.arguments)).join('');
    }
    return entry.content;
  }).join('\n');
}

/**
 * The reply's own words, in order (its messages, without tool calls or the
 * app's notes) — what the reply said, for anything that reads it as text.
 */
export function transcriptWords(entries: TranscriptEntry[]): string {
  return entries
    .filter((entry): entry is Extract<TranscriptEntry, { role: 'assistant' }> => entry.role === 'assistant')
    .map((entry) => entry.content.trim())
    .filter(Boolean)
    .join('\n\n');
}

/** A stored transcript, read back tolerantly (null when it isn't one). */
export function parseTranscript(json: string | null | undefined): TranscriptEntry[] | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as unknown;
    if (!Array.isArray(value)) return null;
    const entries = value.filter((e): e is TranscriptEntry => {
      if (!e || typeof e !== 'object') return false;
      const r = (e as { role?: unknown }).role;
      const content = (e as { content?: unknown }).content;
      if (typeof content !== 'string') return false;
      if (r === 'tool') return typeof (e as { toolCallId?: unknown }).toolCallId === 'string';
      return r === 'assistant' || r === 'user';
    });
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

/** What a tool call stands for when the reply ended before it ran. */
export const NOT_RUN_RESULT = '[Not run: the reply ended before this call ran.]';

/**
 * Every tool call followed by its result: a call the reply ended before
 * running gets a "not run" result, so the transcript is one a server accepts.
 */
export function withAllResults(entries: TranscriptEntry[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    out.push(entry);
    if (entry.role !== 'assistant' || !entry.toolCalls?.length) continue;
    const answered = new Set<string>();
    while (i + 1 < entries.length && entries[i + 1].role === 'tool') {
      const result = entries[++i] as Extract<TranscriptEntry, { role: 'tool' }>;
      answered.add(result.toolCallId);
      out.push(result);
    }
    for (const call of entry.toolCalls) {
      if (!answered.has(call.id)) out.push({ role: 'tool', toolCallId: call.id, name: call.name, content: NOT_RUN_RESULT });
    }
  }
  return out;
}

/** The OpenAI-style chat message the local-model servers take. */
export type ServerMessage = {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};

const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
  } catch {
    return { raw };
  }
};

/** The transcript of a reply from the server messages it added (trimmed for later turns). */
export function transcriptFromServer(messages: ServerMessage[]): TranscriptEntry[] {
  const names = new Map<string, string>();
  const entries: TranscriptEntry[] = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).map((c) => {
        names.set(c.id, c.function.name);
        return { id: c.id, name: c.function.name, arguments: parseArgs(c.function.arguments) };
      });
      if (!m.content?.trim() && calls.length === 0) continue;
      entries.push(calls.length > 0 ? { role: 'assistant', content: m.content ?? '', toolCalls: calls } : { role: 'assistant', content: m.content ?? '' });
    } else if (m.role === 'tool' && m.tool_call_id) {
      entries.push({ role: 'tool', toolCallId: m.tool_call_id, name: names.get(m.tool_call_id) ?? '', content: m.content ?? '' });
    } else if (m.role === 'user' && m.content) {
      entries.push({ role: 'user', content: m.content });
    }
  }
  return forLaterTurns(withAllResults(entries));
}

/** A transcript as server messages, to send it back in a later turn. */
export function transcriptToServer(entries: TranscriptEntry[]): ServerMessage[] {
  return withAllResults(entries).map((entry) => {
    if (entry.role === 'tool') return { role: 'tool', tool_call_id: entry.toolCallId, content: entry.content };
    if (entry.role === 'user') return { role: 'user', content: entry.content };
    if (!entry.toolCalls?.length) return { role: 'assistant', content: entry.content };
    return {
      role: 'assistant',
      content: entry.content.trim() ? entry.content : null,
      tool_calls: entry.toolCalls.map((call) => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: JSON.stringify(call.arguments) } })),
    };
  });
}

const APP_NOTE = /^> \*\*Novel Engine:\*\*.*$/gm;

/**
 * The transcript as saved with its reply: the app's notes added to the reply
 * while it ran (a protected file put back, …) and how it ended, if it was
 * stopped or cut off, close it — in a later turn the model sees those too.
 */
export function closeTranscript(entries: TranscriptEntry[] | undefined, replyText: string, endMarker?: string): TranscriptEntry[] | undefined {
  if (!entries?.length) return undefined;
  const extra = [...(replyText.match(APP_NOTE) ?? []), ...(endMarker ? [endMarker] : [])];
  return extra.length > 0 ? [...entries, { role: 'assistant', content: extra.join('\n\n') }] : entries;
}
