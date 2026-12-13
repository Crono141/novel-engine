import { app, BrowserWindow, ipcMain, nativeTheme, protocol, net, shell } from 'electron';
import path from 'node:path';
import { accessSync, constants as fsConstants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFile as execFileCb, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFileCb);

/**
 * Apps launched from the Dock, Finder or a desktop launcher don't inherit the
 * user's terminal PATH, so `claude`, `codex` and `ollama` installed via npm,
 * nvm, homebrew or Claude's own installer (~/.local/bin) can be invisible to
 * child_process.spawn/execFile.
 *
 * Fix: ask the user's login shell for its PATH (macOS/Linux), merge it with
 * the PATH this process already has, and add well-known install folders that
 * exist (see cliSearchPath.ts) — a login shell skips ~/.zshrc / ~/.bashrc,
 * where those folders are often added.
 */
async function fixShellPath(): Promise<void> {
  let loginShellPath: string | null = null;
  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      const shell = process.env.SHELL ?? '/bin/bash';
      const { stdout } = await execFileAsync(shell, ['-l', '-c', 'echo $PATH'], {
        timeout: 5_000,
      });
      loginShellPath = stdout.trim() || null;
    } catch {
      // Cannot resolve the login shell PATH — keep the current PATH and known folders.
    }
  }
  process.env.PATH = cliSearchPath({
    platform: process.platform,
    home: homedir(),
    loginShellPath,
    currentPath: process.env.PATH,
    isDirectory: (dir) => {
      try {
        return statSync(dir).isDirectory();
      } catch {
        return false;
      }
    },
    listDir: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
  });
}

// Prevent uncaught errors from crashing the app — log and continue.
// The most common cause is EPIPE when a spawned CLI process dies mid-stream.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
import squirrelStartup from 'electron-squirrel-startup';
if (squirrelStartup) {
  app.quit();
}

// Linux: prefer X11 over native Wayland (GPU crashes on some drivers); the
// AppImage cannot pass the flag itself, so it relaunches once with it.
import { cleanRelaunchCommand, hasOzoneArg, x11RelaunchTarget, X11_SWITCH } from './linuxDisplay';
import { runStartup } from './startup';
import { cliSearchPath } from './cliSearchPath';
import { codexModelsFromCache } from './codexModels';
import { installTextContextMenu } from './textContextMenu';
const x11Relaunch = x11RelaunchTarget({
  platform: process.platform,
  env: process.env,
  // Look at what was actually passed: Electron adds its own auto-detected
  // --ozone-platform to app.commandLine before this code runs.
  hasOzoneSwitch: hasOzoneArg(process.argv),
});
if (x11Relaunch) {
  console.log(`[startup] Wayland session: relaunching with ${X11_SWITCH} (pass --ozone-platform=wayland to use native Wayland)`);
}

// Infrastructure
import { SettingsService } from '@infra/settings';
import { DatabaseService } from '@infra/database';
import { AgentService } from '@infra/agents';
import { FileSystemService, BookWatcher, BooksDirWatcher, KeptTextStore, resolveWithinBook } from '@infra/filesystem';
import { ClaudeCodeClient } from '@infra/claude-cli';
import { CodexCliClient } from '@infra/codex-cli';
import { OllamaCodeClient, OllamaCliRunner } from '@infra/ollama-cli';
import { LlamaServerClient } from '@infra/llama-server';
import { ProviderRegistry, OpenAiCompatibleProvider } from '@infra/providers';
import { resolvePandocPath, resolvePandocExportAssets } from '@infra/pandoc';
import { SeriesService } from '@infra/series';
import { GitHubReleaseChecker } from '@infra/updates';
import { BUILT_IN_PROVIDER_CONFIGS, OLLAMA_CLI_PROVIDER_ID, LLAMA_SERVER_PROVIDER_ID, CLAUDE_CLI_PROVIDER_ID, CODEX_CLI_PROVIDER_ID, FABLE_MODEL_ID, UPDATE_REPOSITORY } from '@domain/constants';
import type { ModelInfo, ProviderId } from '@domain/types';
import { activeProviderIds, resolveProviderActivation } from '@domain/providerActivation';
import { ProviderActivator, type ProviderProbe } from './providerActivator';

// Application
import { AuditService } from '@app/AuditService';
import { ChatService } from '@app/ChatService';
import { ChatLibraryService } from '@app/ChatLibraryService';
import { HotTakeService } from '@app/HotTakeService';
import { AdhocRevisionService } from '@app/AdhocRevisionService';
import { PitchRoomService } from '@app/PitchRoomService';
import { HelperService } from '@app/HelperService';
import { StreamManager } from '@app/StreamManager';
import { ChapterValidator } from '@app/ChapterValidator';
import { PipelineService } from '@app/PipelineService';
import { BuildService } from '@app/BuildService';
import { UsageService } from '@app/UsageService';
import { RevisionQueueService } from '@app/RevisionQueueService';
import { MotifLedgerService } from '@app/MotifLedgerService';
import { VersionService } from '@app/VersionService';
import { ManuscriptImportService } from '@app/ManuscriptImportService';
import { SourceGenerationService } from '@app/SourceGenerationService';
import { SeriesImportService } from '@app/SeriesImportService';
import { FindReplaceService } from '@app/FindReplaceService';
import { FileOrganizerService } from '@app/FileOrganizerService';
import { ChapterStructureService } from '@app/ChapterStructureService';
import { BookActivityRegistry } from '@app/BookActivityRegistry';
import { UnsavedTextService } from '@app/UnsavedTextService';
import { DashboardService } from '@app/DashboardService';
import { StatisticsService } from '@app/StatisticsService';
import { QueryService } from '@app/QueryService';
import { AutoTurnResumer } from '@app/AutoTurnResumer';

// IPC
import { registerIpcHandlers } from './ipc/handlers';
import { setTrustedUrlConfig, isTrustedAppUrl } from './trustedUrl';

// Notifications
import { NotificationManager } from './notifications';

// Bootstrap
import { bootstrap, needsBootstrap, ensureAgents, ensureUserGuide } from './bootstrap';

// Vite globals injected by Electron Forge
declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

// Module-level references for lifecycle cleanup
let db: DatabaseService;
/** The Ollama CLI runner — stops the `ollama serve` the app started when the app quits. */
let ollamaRunner: OllamaCliRunner | null = null;
let providerActivator: ProviderActivator | null = null;
let bookWatcher: BookWatcher | null = null;
let booksDirWatcher: BooksDirWatcher | null = null;
let mainWindow: BrowserWindow | null = null;
/** Renderer-reported activity (auto-draft) that keeps a book busy; cleared when the renderer reloads. */
let bookActivity: BookActivityRegistry | null = null;

// Variable captured by the protocol handler (assigned during initializeApp)
let booksDir: string;

// ── Custom Protocol ────────────────────────────────────────────────
// Register before app.whenReady() per Electron docs
protocol.registerSchemesAsPrivileged([
  { scheme: 'novel-asset', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);


// ── Codex Model Discovery ────────────────────────────────────────

async function fetchCodexModels(fallback: ModelInfo[]): Promise<ModelInfo[]> {
  const fallbackModels = normalizeCodexModels(fallback);

  try {
    // Codex keeps its files in $CODEX_HOME (default ~/.codex). os.homedir(),
    // not $HOME, which normally isn't set on Windows.
    const codexHome = process.env.CODEX_HOME || path.join(homedir(), '.codex');
    const cachePath = path.join(codexHome, 'models_cache.json');
    const raw = readFileSync(cachePath, 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    const discovered = normalizeCodexModels(codexModelsFromCache(parsed).map((m) => ({
      ...m,
      providerId: CODEX_CLI_PROVIDER_ID,
      supportsThinking: true,
      supportsToolUse: true,
    })));
    if (discovered.length > 0) {
      return discovered;
    }
  } catch {
    // Missing or unparseable cache — fall back to built-in defaults.
  }

  return fallbackModels;
}

function normalizeCodexModels(models: ModelInfo[]): ModelInfo[] {
  return models.map((model) => ({
    ...model,
    providerId: CODEX_CLI_PROVIDER_ID,
    supportsThinking: true,
    supportsToolUse: true,
  }));
}

// ── Ollama Model Discovery ────────────────────────────────────────

function isLocalOllamaBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return baseUrl.includes('127.0.0.1') || baseUrl.includes('localhost');
  }
}

async function fetchOllamaModels(ollamaBaseUrl: string, runner: OllamaCliRunner): Promise<ModelInfo[]> {
  if (isLocalOllamaBaseUrl(ollamaBaseUrl)) {
    const cliModels = await runner.listModels();
    const models: ModelInfo[] = cliModels.map((model) => ({
      id: model.name,
      label: model.name.replace(/:latest$/, ''),
      description: `Ollama model — ${model.name}`,
      providerId: OLLAMA_CLI_PROVIDER_ID,
      supportsThinking: false,
      supportsToolUse: true,
    }));

    await Promise.allSettled(models.map(async (model) => {
      model.contextWindow = await runner.showModelContext(model.id);
    }));

    return models;
  }

  try {
    const resp = await fetch(`${ollamaBaseUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return [];

    const data = await resp.json() as { models?: { name: string }[] };
    const models: ModelInfo[] = (data.models ?? []).map((model) => ({
      id: model.name,
      label: model.name.replace(/:latest$/, ''),
      description: `Ollama model — ${model.name}`,
      providerId: OLLAMA_CLI_PROVIDER_ID,
      supportsThinking: false,
      supportsToolUse: true,
    }));

    await Promise.allSettled(models.map(async (model) => {
      try {
        const r = await fetch(`${ollamaBaseUrl}/api/show`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: model.id }),
          signal: AbortSignal.timeout(5_000),
        });
        if (!r.ok) return;
        const d = await r.json() as Record<string, unknown>;
        const mi = d.model_info as Record<string, unknown> | undefined;
        if (!mi) return;
        for (const [k, v] of Object.entries(mi)) {
          if (k.endsWith('.context_length') && typeof v === 'number') {
            model.contextWindow = v;
            break;
          }
        }
      } catch { /* contextWindow stays undefined */ }
    }));

    return models;
  } catch {
    console.warn('[startup] Failed to fetch remote Ollama models');
    return [];
  }
}

// ── llama-server Model Discovery ─────────────────────────────────

/**
 * Fetch models from a llama-server instance via `/v1/models`.
 * llama-server typically serves a single model, but the endpoint
 * returns it in OpenAI format. In router mode it lists several models,
 * each with a load status.
 */
async function fetchLlamaServerModels(client: LlamaServerClient): Promise<ModelInfo[]> {
  const baseUrl = client.getBaseUrl();
  try {
    const resp = await fetch(`${baseUrl}/v1/models`, {
      method: 'GET',
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return [];
    const data = await resp.json() as {
      data?: Array<{ id: string; owned_by?: string; status?: { value?: string } }>;
    };
    const entries = data.data ?? [];
    const models: ModelInfo[] = entries.map((m) => ({
      id: m.id,
      label: m.id.split('/').pop() ?? m.id,
      description: `llama-server model — ${m.id}`,
      providerId: LLAMA_SERVER_PROVIDER_ID,
      supportsThinking: true,  // assume reasoning model per user
      supportsToolUse: true,
    }));

    // Report the server's real per-slot context window so context building
    // (ChatService, MultiCallOrchestrator) budgets against it instead of the
    // 250K global ceiling. Models the server doesn't report keep
    // contextWindow undefined (callers fall back to MAX_CALL_CONTEXT_TOKENS).
    const windows = await client.getDiscoveryContextWindows(
      entries.map((m) => ({ id: m.id, status: m.status?.value })),
    );
    for (const model of models) model.contextWindow = windows.get(model.id);

    return models;
  } catch {
    console.warn('[startup] Failed to fetch llama-server models');
    return [];
  }
}

// ── Fable Model Probe ─────────────────────────────────────────────

/**
 * Check whether this account can use Claude Fable (the CLI's `fable` alias).
 *
 * The CLI validates model names locally before making any API call, so an
 * unrecognised model ID exits immediately with a human-readable error rather
 * than spending tokens. For a valid model the probe sends a single-character
 * prompt (minimal cost) to confirm the model is accessible to this account.
 *
 * Returns true  → fable is available; add it to the selectable model list.
 * Returns false → fable is unknown or not accessible; skip silently.
 */
async function probeFableModel(): Promise<boolean> {
  try {
    const { stdout, stderr } = await execFileAsync(
      'claude',
      ['-p', '.', '--model', FABLE_MODEL_ID, '--output-format', 'json'],
      { timeout: 10_000 },
    );
    const combined = stdout + stderr;
    // The CLI rejects unknown / inaccessible models with a recognisable message
    // before touching the API — so this branch is fast and free.
    if (
      combined.includes('issue with the selected model') ||
      combined.includes('may not exist or you may not have access')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ── Window ─────────────────────────────────────────────────────────

/** The 256 px window icon: bundled into resources/ (packaged) or in assets/ (dev). */
function linuxWindowIcon(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'window-icon.png')
    : path.join(app.getAppPath(), 'assets', 'window-icon.png');
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#09090b' : '#ffffff',
    // Linux: the window carries its own icon, so the taskbar shows it even
    // when it can't match the window to an installed desktop entry (KDE under
    // XWayland showed a generic X11 icon). Other platforms use the app bundle's.
    ...(process.platform === 'linux' ? { icon: linuxWindowIcon() } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Lock the window to the app's own page: block any navigation or redirect away
  // from it, and deny new windows (safe https: links go to the OS browser).
  // Without this, injected content (meta-refresh / window.open), or an .html file
  // the agent writes into the books folder and links in a reply, could load into
  // the main window and keep the full window.novelEngine bridge. The trusted URL
  // is the exact dev origin, or in a packaged build the exact index.html file —
  // a bare `file://` prefix is not enough. Shared with the IPC sender guard.
  const prodIndexPath = path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`);
  setTrustedUrlConfig({
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    prodIndexHref: MAIN_WINDOW_VITE_DEV_SERVER_URL
      ? undefined
      : pathToFileURL(prodIndexPath).href,
  });

  const blockNav = (e: Electron.Event, url: string): void => {
    if (!isTrustedAppUrl(url)) e.preventDefault();
  };
  // A reloaded renderer forgets its auto-draft runs — so does main.
  mainWindow.webContents.on('did-start-loading', () => bookActivity?.clear());
  mainWindow.webContents.on('will-navigate', blockNav);
  // Right-click menu for text: spelling suggestions, Add to Dictionary, Cut/Copy/Paste.
  installTextContextMenu(mainWindow.webContents);
  mainWindow.webContents.on('will-redirect', blockNav);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Forward maximize/unmaximize events to renderer for title bar button state
  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized');
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:unmaximized');
  });

  // Vite dev server or production file
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(prodIndexPath);
  }
}

// ── Window Controls (for custom title bar on Windows/Linux) ───────

function registerWindowControlHandlers(): void {
  ipcMain.on('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.on('window:maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) {
      win.isMaximized() ? win.unmaximize() : win.maximize();
    }
  });

  ipcMain.on('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle('window:isMaximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });
}

// ── Composition Root ───────────────────────────────────────────────

async function initializeApp(): Promise<void> {
  // Expand PATH before anything else so child processes can find `claude`
  // and other user-installed binaries (nvm node, homebrew tools, etc.)
  await fixShellPath();

  const userDataPath = app.getPath('userData');

  // In dev mode with Electron Forge + Vite, `__dirname` resolves to the Vite
  // output directory (`.vite/build/`), not the project root. `app.getAppPath()`
  // is more reliable as Forge sets this to the project root during `electron-forge start`.
  //
  // In production, `process.resourcesPath` already points to the `resources/` folder
  // inside the app bundle. In development, the binary lives in `{projectRoot}/resources/`,
  // so we append that segment manually to match what `resolvePandocPath` expects.
  const resourcesPath = app.isPackaged
    ? process.resourcesPath
    : path.join(app.getAppPath(), 'resources');

  // Agent source directory resolution:
  //   - Production: `extraResource: ['./agents']` bundles the agents directory
  //     directly into `process.resourcesPath/agents/`.
  //   - Dev: the agents directory lives at the project root (`{appPath}/agents/`),
  //     NOT inside `resources/`. Using `path.join(resourcesPath, 'agents')` in dev
  //     would look for `resources/agents/` which does not exist.
  const agentsSourceDir = app.isPackaged
    ? path.join(process.resourcesPath, 'agents')
    : path.join(app.getAppPath(), 'agents');

  // 1a. Bootstrap (first run only)
  if (await needsBootstrap(userDataPath)) {
    await bootstrap(userDataPath, agentsSourceDir);
  }

  // 1b. Always ensure agent files are present — recovers installations where
  //     bootstrap ran before the source directory was correctly populated.
  //     Also refreshes prompts the user never edited to the new bundled
  //     defaults (see shipped-versions.json); edited prompts are left alone.
  await ensureAgents(path.join(userDataPath, 'custom-agents'), agentsSourceDir);

  // 1c. Copy user guide for the Helper agent (always overwrite to keep current)
  const guideSourcePath = app.isPackaged
    ? path.join(process.resourcesPath, 'docs', 'USER_GUIDE.md')
    : path.join(app.getAppPath(), 'docs', 'USER_GUIDE.md');
  await ensureUserGuide(userDataPath, guideSourcePath);

  // 2. Resolve paths
  booksDir = path.join(userDataPath, 'books');
  const agentsDir = path.join(userDataPath, 'custom-agents');
  const dbPath = path.join(userDataPath, 'novel-engine.db');
  const pandocPath = resolvePandocPath(resourcesPath);

  // 3. Instantiate infrastructure
  const settings = new SettingsService(userDataPath);
  db = new DatabaseService(dbPath);
  const agents = new AgentService(agentsDir);
  const fs = new FileSystemService(booksDir, userDataPath);
  const claudeClient = new ClaudeCodeClient(booksDir, db);

  // 3b. Initialize provider registry
  const providerRegistry = new ProviderRegistry(settings);

  // Register every built-in provider, but contact only the ones the writer
  // switched on in the Writing settings (ProviderActivator, below): an
  // inactive provider is never probed — Ollama in particular is never started.
  const appSettings = await settings.load();
  const startupActive = new Set(activeProviderIds(resolveProviderActivation(appSettings)));
  const claudeConfig = appSettings.providers.find(p => p.id === 'claude-cli');
  providerRegistry.registerProvider(claudeClient, {
    ...(claudeConfig ?? BUILT_IN_PROVIDER_CONFIGS[0]),
    enabled: startupActive.has(CLAUDE_CLI_PROVIDER_ID),
  });

  // The optional Claude Fable model: the Claude CLI validates model names
  // locally before touching the API, so an unavailable model fails instantly
  // (no tokens spent). Listed only if the probe confirms access.
  const addFableIfAvailable = async (): Promise<void> => {
    if (!(await probeFableModel())) {
      console.log('[startup] Claude Fable not available — skipped');
      return;
    }
    const existingClaudeConfig = providerRegistry.getProviderConfig(CLAUDE_CLI_PROVIDER_ID);
    if (existingClaudeConfig && !existingClaudeConfig.models.some(m => m.id === FABLE_MODEL_ID)) {
      providerRegistry.updateProviderConfig(CLAUDE_CLI_PROVIDER_ID, {
        models: [
          ...existingClaudeConfig.models,
          {
            id: FABLE_MODEL_ID,
            label: 'Claude Fable',
            description: 'Most capable — slower and pricier (always the newest Fable)',
            providerId: CLAUDE_CLI_PROVIDER_ID,
            contextWindow: 200_000,
            supportsThinking: true,
            supportsToolUse: true,
          },
        ],
      });
    }
    console.log('[startup] Claude Fable available — added to Claude CLI model list');
  };

  // Codex CLI
  const savedCodexConfig = appSettings.providers.find(p => p.id === CODEX_CLI_PROVIDER_ID);
  const codexClient = new CodexCliClient(booksDir, db);
  const codexBaseConfig = savedCodexConfig
    ?? BUILT_IN_PROVIDER_CONFIGS.find(p => p.id === CODEX_CLI_PROVIDER_ID)!;
  providerRegistry.registerProvider(codexClient, {
    ...codexBaseConfig,
    enabled: false,
    models: normalizeCodexModels(codexBaseConfig.models),
    defaultModel: codexBaseConfig.defaultModel ?? normalizeCodexModels(codexBaseConfig.models)[0]?.id,
  });

  // Ollama
  const savedOllamaConfig = appSettings.providers.find(p => p.id === OLLAMA_CLI_PROVIDER_ID);
  const ollamaCliRunner = new OllamaCliRunner();
  ollamaRunner = ollamaCliRunner;
  const ollamaClient = new OllamaCodeClient(booksDir, db, savedOllamaConfig?.baseUrl, ollamaCliRunner);
  ollamaClient.setMaxContextTokens(savedOllamaConfig?.maxContextTokens);
  const ollamaBaseConfig = savedOllamaConfig
    ?? BUILT_IN_PROVIDER_CONFIGS.find(p => p.id === OLLAMA_CLI_PROVIDER_ID)!;
  providerRegistry.registerProvider(ollamaClient, { ...ollamaBaseConfig, enabled: false, models: [], defaultModel: undefined });

  // llama-server
  const savedLlamaConfig = appSettings.providers.find(p => p.id === LLAMA_SERVER_PROVIDER_ID);
  const llamaClient = new LlamaServerClient(booksDir, db, savedLlamaConfig?.baseUrl);
  const llamaBaseConfig = savedLlamaConfig
    ?? BUILT_IN_PROVIDER_CONFIGS.find(p => p.id === LLAMA_SERVER_PROVIDER_ID)!;
  providerRegistry.registerProvider(llamaClient, { ...llamaBaseConfig, enabled: false, models: [], defaultModel: undefined });

  // What each built-in provider's check does — run only for active providers.
  const providerProbes: Partial<Record<ProviderId, ProviderProbe>> = {
    [CLAUDE_CLI_PROVIDER_ID]: async () => {
      await addFableIfAvailable();
      return { available: true };
    },
    [CODEX_CLI_PROVIDER_ID]: async () => {
      codexClient.invalidateAvailabilityCache();
      const available = await codexClient.isAvailable();
      await settings.update({ hasCodexCli: available });
      const models = available
        ? await fetchCodexModels(codexBaseConfig.models)
        : normalizeCodexModels(codexBaseConfig.models);
      console.log(`[startup] Codex CLI ${available ? `detected — ${models.length} model(s)` : 'not found'}`);
      return { available, models };
    },
    [OLLAMA_CLI_PROVIDER_ID]: async () => {
      ollamaClient.invalidateAvailabilityCache();
      const available = await ollamaClient.isAvailable();
      if (!available) {
        console.log(`[startup] Ollama not reachable at ${ollamaClient.getBaseUrl()}`);
        return { available: false, models: [] };
      }
      const models = await fetchOllamaModels(ollamaClient.getBaseUrl(), ollamaCliRunner);
      // Budget context building against what each model can actually have on
      // this machine (memory, user cap), not its full advertised window.
      await Promise.allSettled(models.map(async (model) => {
        const window = await ollamaClient.getContextWindow(model.id, model.contextWindow);
        if (window.tokens !== undefined) model.contextWindow = window.tokens;
        console.log(`[startup] Ollama ${model.id}: context window ${window.tokens?.toLocaleString() ?? 'unknown'} (${window.detail})`);
      }));
      console.log(`[startup] Ollama detected at ${ollamaClient.getBaseUrl()} — ${models.length} model(s) available`);
      return { available: true, models };
    },
    [LLAMA_SERVER_PROVIDER_ID]: async () => {
      llamaClient.invalidateAvailabilityCache();
      const available = await llamaClient.isAvailable();
      const models = available ? await fetchLlamaServerModels(llamaClient) : [];
      console.log(`[startup] llama-server ${available ? `detected at ${llamaClient.getBaseUrl()} — ${models.length} model(s)` : `not reachable at ${llamaClient.getBaseUrl()}`}`);
      return { available, models };
    },
  };

  // Initialize user-configured providers from settings
  for (const config of appSettings.providers) {
    if (config.id === 'claude-cli') continue;
    if (config.id === CODEX_CLI_PROVIDER_ID) continue; // already registered above
    if (config.id === OLLAMA_CLI_PROVIDER_ID) continue; // already registered above
    if (config.id === LLAMA_SERVER_PROVIDER_ID) continue; // already registered above
    if (!config.enabled) continue;

    if (config.type === 'openai-compatible') {
      const provider = new OpenAiCompatibleProvider(
        config.id,
        config.baseUrl ?? 'http://localhost:11434',
        config.apiKey ?? '',
        config.capabilities,
      );
      providerRegistry.registerProvider(provider, config);
    }
  }

  // Installed command-line tools (a version check only — nothing is started),
  // so the Writing settings know which providers are set up.
  await settings.detectClaudeCli();
  await settings.detectCodexCli();
  await settings.update({ hasOllamaCli: await ollamaCliRunner.detect() });

  providerActivator = new ProviderActivator({
    registry: providerRegistry,
    settings,
    probes: providerProbes,
    // Switched off everywhere: stop the Ollama server if the app started it.
    onDeactivated: { [OLLAMA_CLI_PROVIDER_ID]: () => ollamaCliRunner.stopServe() },
  });
  await providerActivator.startup();

  providerRegistry.setDefaultProvider(appSettings.activeProviderId);
  // Never rewrite the writer's model choice here: a local server that's still
  // starting (or has another model loaded) isn't a reason to switch them to a
  // different model for good. Sending checks again and says so if it's missing.
  {
    const resolved = providerRegistry.resolveModelSelection(appSettings.model, appSettings.activeProviderId);
    if (resolved.didFallback) {
      console.warn(`[startup] Chosen model ${appSettings.model} isn't available yet — keeping the setting; sending will check again.`);
    }
  }

  const providers = new AutoTurnResumer(providerRegistry);

  // 3.5 Auto-reconcile any book folders whose name diverged from the
  //      title stored in about.json (e.g. after a direct on-disk edit).
  //      This runs once at startup before the window opens, so it is
  //      transparent to the user.
  try {
    const slugMigrations = await fs.reconcileBookSlugs();
    for (const { oldSlug, newSlug } of slugMigrations) {
      db.updateBookSlug(oldSlug, newSlug);
    }
  } catch (err) {
    console.warn('[startup] reconcileBookSlugs failed:', err);
  }

  // 4. Instantiate application services
  const usage = new UsageService(db);
  const chapterValidator = new ChapterValidator(booksDir);
  const streamManager = new StreamManager(db, usage);
  const audit = new AuditService(settings, agents, providers, db, fs, usage);
  const pitchRoom = new PitchRoomService(agents, providers, db, fs, streamManager);
  const hotTake = new HotTakeService(agents, providers, db, fs, streamManager);
  const adhocRevision = new AdhocRevisionService(agents, audit, providers, db, fs, streamManager);
  const series = new SeriesService(userDataPath);
  const version = new VersionService(db, fs);
  const chat = new ChatService(settings, agents, db, providers, fs, chapterValidator, pitchRoom, hotTake, adhocRevision, streamManager, series, version);
  const chatLibrary = new ChatLibraryService(
    db,
    providers,
    settings,
    (bookSlug) => {
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          w.webContents.send('chat:conversationsChanged', bookSlug);
        } catch { /* window closing */ }
      }
    },
    (record) => streamManager.recordUsage(record),
  );
  chat.setAfterTurn((conversationId, model) => chatLibrary.autoTitle(conversationId, model));
  const pipeline = new PipelineService(fs);
  const build = new BuildService(fs, pandocPath, booksDir, resolvePandocExportAssets(resourcesPath));
  const revisionQueue = new RevisionQueueService(fs, providers, agents, db, settings, version);
  const motifLedger = new MotifLedgerService(fs, providers, settings);
  motifLedger.setNormalizationCallback((status, error) => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        w.webContents.send('motifLedger:normalizing', status, error);
      } catch { /* window closing */ }
    }
  });
  const findReplace = new FindReplaceService(fs, version);
  const manuscriptImport = new ManuscriptImportService(fs, pandocPath);
  const seriesImport = new SeriesImportService(manuscriptImport, series);
  const sourceGeneration = new SourceGenerationService(settings, agents, db, fs, providers);
  const helper = new HelperService(settings, agents, db, fs, providers, streamManager, userDataPath);
  const dashboard = new DashboardService(db, fs, pipeline);
  const statistics = new StatisticsService(db, fs);
  const queryService = new QueryService(fs, chat);
  // A book is "busy" while an agent streams into it or its revision queue runs —
  // the Explorer and chapter list refuse to restructure it then.
  const activity = new BookActivityRegistry();
  bookActivity = activity;
  const isBookBusy = (bookSlug: string): boolean =>
    streamManager.isBookBusy(bookSlug) ||
    revisionQueue.getQueueStatus(bookSlug).isRunning ||
    activity.isBusy(bookSlug);
  const fileOrganizer = new FileOrganizerService(fs, version, isBookBusy);
  // NOVEL_ENGINE_TEST_FAULTS=restructure-stuck simulates a locked chapter folder
  // (phase-2 moves and in-process rollback fail) — for testing recovery only.
  const restructureFaults = (process.env.NOVEL_ENGINE_TEST_FAULTS ?? '').split(',').includes('restructure-stuck');
  const chapterStructure = new ChapterStructureService(fs, version, fileOrganizer, revisionQueue, motifLedger, {
    injectFault: restructureFaults
      ? () => {
          throw Object.assign(new Error('EPERM: operation not permitted (test fault)'), { code: 'EPERM' });
        }
      : undefined,
  });
  // Finish any chapter restructure a crash or locked folder interrupted.
  fs.listBooks()
    .then((books) => chapterStructure.recoverAll(books.map((b) => b.slug)))
    .catch((err: unknown) => console.error('[startup] Chapter recovery failed:', err));
  const unsavedText = new UnsavedTextService(new KeptTextStore(userDataPath), fs, version, isBookBusy);
  const notifications = new NotificationManager(settings);

  // 4b. Recover orphaned stream sessions and prune old event data
  try {
    await chat.recoverOrphanedSessions();
  } catch (err) {
    console.warn('[startup] recoverOrphanedSessions failed:', err);
  }
  try {
    db.pruneStreamEvents(7);
  } catch (err) {
    console.warn('[startup] pruneStreamEvents failed:', err);
  }

  // Prune old file versions (keep last 50 per file per book)
  try {
    const books = await fs.listBooks();
    for (const book of books) {
      await version.pruneVersions(book.slug, 50);
    }
  } catch (err) {
    console.warn('[startup] pruneFileVersions failed:', err);
  }

  // 5. Sync Electron native theme with user preference (affects window frame color)
  nativeTheme.themeSource = appSettings.theme === 'system' ? 'system' : appSettings.theme;

  // 6. Register custom protocol handler for serving local assets to renderer
  protocol.handle('novel-asset', (request) => {
    const url = new URL(request.url);

    if (url.hostname === 'cover') {
      const bookSlug = url.pathname.replace(/^\//, '');

      try {
        // Confine both the slug and the stored coverImage to the book directory:
        // about.coverImage is attacker-controllable (imported/shared book), and
        // this protocol handler is reachable by any page, bypassing the IPC guard.
        const aboutPath = resolveWithinBook(booksDir, bookSlug, 'about.json');
        const aboutRaw = readFileSync(aboutPath, 'utf-8');
        const about = JSON.parse(aboutRaw) as { coverImage?: string };

        if (about.coverImage) {
          const coverAbsPath = resolveWithinBook(booksDir, bookSlug, about.coverImage);
          return net.fetch(pathToFileURL(coverAbsPath).href);
        }
      } catch {
        // Missing/malformed about.json, or a path that escapes the book — 404.
      }

      return new Response('Not found', { status: 404 });
    }

    return new Response('Not found', { status: 404 });
  });

  // 7. Set up file system watchers
  //    a) Active-book watcher — notifies renderer when files change inside the open book
  bookWatcher = new BookWatcher(booksDir, async (changedPaths) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('chat:filesChanged', changedPaths);
    }

    // Fallback snapshot: catches external edits and manual file drops for active book.
    // Primary agent-write capture is in the IPC handlers (chat:send, hot-take, etc.)
    // which have the correct bookSlug for any book, not just the active one.
    const activeSlug = await fs.getActiveBookSlug().catch(() => '');
    if (activeSlug) {
      for (const changedPath of changedPaths) {
        version.snapshotFile(activeSlug, changedPath, 'agent').catch(() => {
          // Snapshot failure is non-critical
        });
      }
    }
  });

  // Start watching the active book (if one is set)
  fs.getActiveBookSlug().then((activeSlug) => {
    if (activeSlug) {
      bookWatcher?.watch(activeSlug);
    }
  }).catch(() => {
    // No active book yet — watcher will start when user selects one
  });

  //    b) Books-dir watcher — notifies renderer when a new book directory is
  //       added or removed while the app is running (e.g. manual folder copy)
  booksDirWatcher = new BooksDirWatcher(booksDir, () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('books:changed');
    }
    // Invalidate series reverse-lookup cache when books change
    series.invalidateCache();
  });
  await booksDirWatcher.start();

  // 8. Register IPC handlers (with hook to switch watcher on book change)
  registerIpcHandlers(
    { settings, agents, db, fs, chat, chatLibrary, audit, pipeline, build, usage, revisionQueue, motifLedger, notifications, version, providerRegistry: providers, providerActivator: providerActivator!, manuscriptImport, sourceGeneration, series, seriesImport, helper, findReplace, dashboard, statistics, query: queryService, updates: new GitHubReleaseChecker(app.getVersion(), UPDATE_REPOSITORY), fileOrganizer, chapterStructure, bookActivity: activity, unsavedText },
    { userDataPath, booksDir },
    {
      onActiveBookChanged: (slug: string) => {
        bookWatcher?.watch(slug);
      },
    },
  );

  // 9. Register window control handlers (custom title bar)
  registerWindowControlHandlers();

  // 10. Create the window
  createWindow();
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// ── App Lifecycle ──────────────────────────────────────────────────

runStartup({
  app,
  x11Relaunch,
  // Not app.relaunch(): its relauncher helper runs from the AppImage's FUSE
  // mount, which is torn down when this process exits, so the new copy never
  // starts. Run the AppImage file again instead (it gets its own mount), and
  // exit only once that process has started. It goes through bash so it
  // carries none of this process's open files: one of them keeps the first
  // AppImage launcher (and its mount) alive for as long as the new copy runs.
  relaunch: (target) => {
    const cmd = cleanRelaunchCommand(target, [...process.argv.slice(1), X11_SWITCH], {
      bash: existsSync('/bin/bash') ? '/bin/bash' : null,
      targetIsExecutable: isExecutable(target),
    });
    return spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore' });
  },
  initialize: initializeApp,
  focusExisting: () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      // macOS keeps running with no windows open — a second launch should open one.
      if (app.isReady()) createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  },
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Clean up database connection and file watchers on quit
app.on('before-quit', () => {
  // An Ollama server the app started would otherwise outlive it (and keep an
  // AppImage's mount busy, so updaters think the app is still running).
  ollamaRunner?.stopServe();
  if (bookWatcher) {
    bookWatcher.stop();
  }
  if (booksDirWatcher) {
    booksDirWatcher.stop();
  }
  if (db) {
    db.close();
  }
});
