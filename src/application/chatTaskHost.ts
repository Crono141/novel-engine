import type { ChatTaskHost } from '@domain/chatTasks';
import type { IDatabaseService } from '@domain/interfaces';

/** One chat's task list, as the agent's task tools use it during a reply. */
export function chatTaskHost(
  db: Pick<IDatabaseService, 'getChatTasks' | 'addChatTasks' | 'updateChatTask' | 'archiveFinishedChatTasks' | 'moveChatTasksToEnd'>,
  conversationId: string,
): ChatTaskHost {
  const current = () => db.getChatTasks(conversationId).filter((t) => !t.archived);
  // Entries an earlier request left unfinished, to go after the new request's entries.
  let carried: string[] = [];
  return {
    list: current,
    add: (texts) => {
      const added = db.addChatTasks(conversationId, texts, 'agent');
      if (added.length > 0 && carried.length > 0) {
        db.moveChatTasksToEnd(conversationId, carried);
        carried = [];
      }
      const ids = new Set(added.map((t) => t.id));
      return current().filter((t) => ids.has(t.id));
    },
    startNewList: () => {
      db.archiveFinishedChatTasks(conversationId);
      // What's left was left unfinished by an earlier request. Nobody is working
      // on it now, so it is open again, and the new request's entries come first:
      // an agent that adds its plan and starts "entry 1" in the same breath means
      // its own first entry, not an old one.
      const left = current();
      for (const task of left) {
        if (task.status === 'in-progress') db.updateChatTask(task.id, { status: 'open' });
      }
      carried = left.map((t) => t.id);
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
