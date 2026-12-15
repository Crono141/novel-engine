import type { ChatTaskHost } from '@domain/chatTasks';
import type { IDatabaseService } from '@domain/interfaces';

/** One chat's task list, as the agent's task tools use it during a reply. */
export function chatTaskHost(db: Pick<IDatabaseService, 'getChatTasks' | 'addChatTasks' | 'updateChatTask'>, conversationId: string): ChatTaskHost {
  return {
    list: () => db.getChatTasks(conversationId),
    add: (texts) => db.addChatTasks(conversationId, texts, 'agent'),
    update: (number, change) => {
      const task = db.getChatTasks(conversationId)[number - 1];
      if (!task) return null;
      return db.updateChatTask(task.id, {
        status: change.status,
        ...(change.note !== undefined ? { note: change.note } : {}),
        ...(change.evidence !== undefined ? { evidence: change.evidence } : {}),
      });
    },
  };
}
