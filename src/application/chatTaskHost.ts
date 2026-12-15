import type { ChatTaskHost } from '@domain/chatTasks';
import type { IDatabaseService } from '@domain/interfaces';

/** One chat's task list, as the agent's task tools use it during a reply. */
export function chatTaskHost(db: Pick<IDatabaseService, 'getChatTasks' | 'addChatTasks' | 'updateChatTask' | 'archiveFinishedChatTasks'>, conversationId: string): ChatTaskHost {
  const current = () => db.getChatTasks(conversationId).filter((t) => !t.archived);
  return {
    list: current,
    add: (texts) => db.addChatTasks(conversationId, texts, 'agent'),
    startNewList: () => {
      db.archiveFinishedChatTasks(conversationId);
    },
    update: (number, change) => {
      const task = current()[number - 1];
      if (!task) return null;
      return db.updateChatTask(task.id, {
        status: change.status,
        ...(change.note !== undefined ? { note: change.note } : {}),
        ...(change.evidence !== undefined ? { evidence: change.evidence } : {}),
      });
    },
  };
}
