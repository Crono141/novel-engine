import { describe, expect, it, vi } from 'vitest';
import type { AuditResult } from '@domain/types';
import { rerunChapterCheck } from './chapterCheck';
import { useChatStore } from '../stores/chatStore';
import { installNovelEngineMock, makeConversation } from '../../test/novelEngineMock';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useChatStore);

const audit = (severity: string): AuditResult =>
  ({ chapter: '04-return', violations: [], summary: { total: 3, by_type: {}, severity } }) as unknown as AuditResult;

describe('rerunChapterCheck', () => {
  it('runs the check again, then the fix-up when it finds enough — not a chat message', async () => {
    const mock = installNovelEngineMock();
    mock.verity.auditChapter.mockResolvedValue(audit('moderate'));
    mock.verity.fixChapter.mockResolvedValue(undefined);
    useChatStore.setState({ activeConversation: makeConversation({ id: 'c1', bookSlug: 'b' }) });
    const setActive = vi.spyOn(useChatStore.getState(), 'setActiveConversation').mockResolvedValue(undefined);

    await rerunChapterCheck('b', '04-return', 'c1');

    expect(mock.verity.auditChapter).toHaveBeenCalledWith('b', '04-return', expect.objectContaining({ conversationId: 'c1' }));
    expect(mock.verity.fixChapter).toHaveBeenCalledWith('b', '04-return', 'c1', audit('moderate'), expect.any(String));
    expect(mock.chat.send).not.toHaveBeenCalled();
    expect(setActive).toHaveBeenCalledWith('c1');
  });

  it('skips the fix-up for a clean check or one that failed again', async () => {
    const mock = installNovelEngineMock();
    mock.verity.auditChapter.mockResolvedValueOnce(audit('clean')).mockResolvedValueOnce(null);
    await rerunChapterCheck('b', '04-return', 'c1');
    await rerunChapterCheck('b', '04-return', 'c1');
    expect(mock.verity.fixChapter).not.toHaveBeenCalled();
  });
});
