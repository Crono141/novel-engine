/**
 * Tool definitions for the Ollama function-calling API.
 *
 * These fully match the tool set that ClaudeCodeClient exposes via
 * `--allowedTools` — Read, Write, Edit, LS, and Bash limited to
 * mkdir/cat/mv/cp/ls/find/wc/rm/rmdir (emulated by BashEmulator).
 *
 * Ollama uses the OpenAI-compatible tool schema format:
 * https://ollama.com/blog/tool-support
 */

/**
 * A single tool definition in Ollama's expected format.
 * Follows the OpenAI function-calling schema.
 */
export type OllamaToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, {
        type: string;
        description: string;
        enum?: string[];
        items?: { type: string };
      }>;
      required: string[];
    };
  };
};

/** Tool call as returned by Ollama in the NDJSON stream. */
export type OllamaToolCall = {
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
};

/**
 * All tools available to Ollama agents.
 *
 * The agent operates within a book's working directory, so all file
 * paths are relative to the book root (e.g. "source/pitch.md",
 * "chapters/01-opening/draft.md").
 *
 * WebSearch queries an external search API so agents can research
 * publishers, agents, and submission guidelines even when running
 * on local models without native web access.
 */
export const OLLAMA_TOOLS: OllamaToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'Read',
      description: 'Read the contents of a file. The file path is relative to the book root directory.',
      parameters: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Relative path to the file to read (e.g. "source/pitch.md", "chapters/01-opening/draft.md")',
          },
        },
        required: ['file_path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'Write',
      description: 'Write content to a file. Creates the file if it does not exist, overwrites if it does — or, with "append": true, adds the content to the end of the file. The file path is relative to the book root directory.',
      parameters: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Relative path to the file to write (e.g. "source/reader-report.md")',
          },
          content: {
            type: 'string',
            description: 'The full content to write to the file (with append: the text to add to its end)',
          },
          append: {
            type: 'boolean',
            description: 'Optional: true to add the content to the end of the file (e.g. the next scene of a chapter) instead of replacing the file',
          },
        },
        required: ['file_path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'Edit',
      description: 'Replace a specific string in a file. The old_string must appear exactly once in the file. Use this for targeted edits rather than rewriting the entire file.',
      parameters: {
        type: 'object',
        properties: {
          file_path: {
            type: 'string',
            description: 'Relative path to the file to edit',
          },
          old_string: {
            type: 'string',
            description: 'The exact text to find and replace (must be unique in the file)',
          },
          new_string: {
            type: 'string',
            description: 'The replacement text',
          },
        },
        required: ['file_path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'LS',
      description: 'List files and directories at a given path. Returns a newline-separated list of entries. The path is relative to the book root directory.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative directory path to list (e.g. "chapters/", "source/"). Use "." for the book root.',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'Bash',
      description:
        'Run a single shell command. Only these commands are allowed: mkdir, cat, mv, cp, '
        + 'ls, find, wc, rm, rmdir. No pipes (|), redirection (>), or command chaining '
        + '(&&, ;). Paths may be relative to the working directory or absolute paths '
        + 'inside the books directory. Example: "mkdir -p chapters/02-midnight".',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The command to run (e.g. "ls chapters/", "mv draft.md source/pitch.md")',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'WebSearch',
      description:
        'Search the web for current information. Use this to find literary agents, '
        + 'publishers, submission guidelines, agent interviews, and Manuscript Wish List '
        + '(MSWL) entries. Returns summarized search results with titles, URLs, and '
        + 'snippets. Use targeted queries for best results.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query (e.g. "literary agents fantasy seeking submissions", "QueryTracker fantasy agents")',
          },
        },
        required: ['query'],
      },
    },
  },
];

/** Tool names that read files (for progress stage inference). */
export const READ_TOOLS = new Set(['Read', 'LS']);

/** Tool names that write/modify files (for progress stage and file tracking). */
export const WRITE_TOOLS = new Set(['Write', 'Edit']);

/**
 * The chat's task list (kept by the app): offered only on the author's own
 * chat turns, alongside the file tools. See @domain/chatTasks.
 */
export const TASK_TOOLS: OllamaToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'TaskAdd',
      description:
        "Add entries to this chat's task list — one per change you and the author have agreed to make. "
        + 'Short and specific, e.g. "Ch 2: replace \'It\'s inefficient\' with Kaori\'s physical reaction".',
      parameters: {
        type: 'object',
        properties: {
          items: { type: 'array', items: { type: 'string' }, description: 'The new entries, in order' },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'TaskUpdate',
      description:
        'Change the state of one entry on the task list, by its number. Mark it "in-progress" when you start it and "done" '
        + 'right after its edit has landed (the app attaches what changed). Dropping an entry is the author\'s decision.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'number', description: 'The entry number on the list' },
          status: { type: 'string', enum: ['open', 'in-progress', 'done'], description: 'The new state' },
          note: { type: 'string', description: 'Optional: one short line for the author' },
        },
        required: ['task', 'status'],
      },
    },
  },
];

export const TASK_TOOL_NAMES = new Set(TASK_TOOLS.map((t) => t.function.name));
