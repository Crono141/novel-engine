import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatLibraryService } from './ChatLibraryService';
import type { DatabaseService } from '@infra/database';
import { makeConversation, makeDb, makeMessage } from '../test/db';
import { makeFakeRegistry, makeFakeSettings, makeScriptedProvider, type ScriptedProvider } from '../test/fakes';

let db: DatabaseService;
let provider: ScriptedProvider;
let changed: string[];

function make(settings: Parameters<typeof makeFakeSettings>[0] = {}): ChatLibraryService {
  return new ChatLibraryService(db, makeFakeRegistry(provider), makeFakeSettings(settings), (slug) => changed.push(slug));
}

function reply(text: string): void {
  provider.scriptNext([
    { type: 'textDelta', text },
    { type: 'done', inputTokens: 10, outputTokens: 5, thinkingTokens: 0, filesTouched: {} },
  ]);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = makeDb();
  provider = makeScriptedProvider();
  changed = [];
  makeConversation(db, { id: 'c1', bookSlug: 'test-book' });
  makeMessage(db, 'c1', { content: 'We want a final dream sequence in chapter 3 where Kaori...' });
  makeMessage(db, 'c1', { role: 'assistant', content: 'Here is a draft of the dream sequence.' });
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('ChatLibraryService.autoTitle', () => {
  it('names a new chat from its opening exchange, with thinking off and no history', async () => {
    reply('Title: "Final dream sequence, ch 3."');

    await make().autoTitle('c1', 'gemma');

    expect(db.getConversation('c1')).toMatchObject({ title: 'Final dream sequence, ch 3', titleSource: 'auto' });
    const call = provider.calls[0];
    expect(call.thinkingBudget).toBe(0);
    expect(call.maxTurns).toBe(1);
    expect(call.model).toBe('gemma');
    expect(call.messages).toHaveLength(1);
    expect(call.messages[0].content).toContain('final dream sequence');
    expect(changed).toEqual(['test-book']);
  });

  it('only once: a titled chat, a renamed chat, or titles turned off are left alone', async () => {
    reply('First title');
    const library = make();
    await library.autoTitle('c1', 'gemma');
    await library.autoTitle('c1', 'gemma');
    expect(provider.calls).toHaveLength(1);

    db.updateConversationMeta('c1', { title: 'Mine' });
    await make().autoTitle('c1', 'gemma');
    expect(db.getConversation('c1')?.title).toBe('Mine');

    makeConversation(db, { id: 'c2' });
    makeMessage(db, 'c2', { content: 'hi' });
    makeMessage(db, 'c2', { role: 'assistant', content: 'hello' });
    await make({ autoTitleChats: false }).autoTitle('c2', 'gemma');
    expect(provider.calls).toHaveLength(1);
  });

  it('keeps the first-message title when the model fails or answers nothing', async () => {
    provider.scriptNext([{ type: 'error', message: 'terminated' }]);
    await make().autoTitle('c1', 'gemma');
    expect(db.getConversation('c1')?.titleSource).toBe('first-message');
  });

  it('the writer renaming during the request wins', async () => {
    provider.setImpl(async (params) => {
      db.updateConversationMeta('c1', { title: 'Renamed meanwhile' });
      params.onEvent({ type: 'textDelta', text: 'Model title' });
      params.onEvent({ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} });
    });
    await make().autoTitle('c1', 'gemma');
    expect(db.getConversation('c1')?.title).toBe('Renamed meanwhile');
  });
});

describe('ChatLibraryService management', () => {
  it('deletes only archived chats; a rename needs a name', () => {
    const library = make();
    expect(() => library.delete('c1')).toThrow(/Archive a chat before deleting/);
    expect(() => library.update('c1', { title: '  ' })).toThrow(/needs a name/);
    library.update('c1', { archived: true });
    library.delete('c1');
    expect(db.getConversation('c1')).toBeNull();
  });
});
