import { describe, expect, it, vi } from 'vitest';
import type { AuditResult } from '@domain/types';
import { runStyleCheck } from './chapterCheck';
import { useChatStore } from '../stores/chatStore';
import { installNovelEngineMock, makeConversation } from '../../test/novelEngineMock';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useChatStore);

const audit = (severity: string): AuditResult =>
  ({ chapter: '04-return', violations: [], summary: { total: 3, by_type: {}, severity } }) as unknown as AuditResult;

describe('runStyleCheck', () => {
  it('runs the check in report mode and changes nothing, even when it finds a lot', async () => {
    const mock = installNovelEngineMock();
    mock.verity.auditChapter.mockResolvedValue(audit('heavy'));
    useChatStore.setState({ activeConversation: makeConversation({ id: 'c1', bookSlug: 'b' }) });
    const setActive = vi.spyOn(useChatStore.getState(), 'setActiveConversation').mockResolvedValue(undefined);

    await runStyleCheck('b', '04-return', 'c1');

    expect(mock.verity.auditChapter).toHaveBeenCalledWith('b', '04-return', expect.objectContaining({ conversationId: 'c1', report: true }));
    expect(mock.verity.fixChapter).not.toHaveBeenCalled();
    expect(mock.chat.send).not.toHaveBeenCalled();
    expect(setActive).toHaveBeenCalledWith('c1');
  });
});
