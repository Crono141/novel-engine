import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerAppImage } from '@reforged/maker-appimage';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Packages the main-process bundle require()s at runtime. They are marked
 * external in vite.main.config.mts; everything else is bundled by Vite.
 */
const RUNTIME_EXTERNALS = ['better-sqlite3', 'archiver', 'undici'];

/** Install-time-only dependencies of the externals that the app never loads. */
const INSTALL_ONLY = new Set(['prebuild-install']);

type Manifest = { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };

/** Names this package directory depends on, including those of copies nested in its own node_modules. */
function dependencyNames(dir: string): string[] {
  const names: string[] = [];
  const manifest = path.join(dir, 'package.json');
  if (existsSync(manifest)) {
    const pkg = JSON.parse(readFileSync(manifest, 'utf-8')) as Manifest;
    names.push(...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {}));
  }
  const nested = path.join(dir, 'node_modules');
  if (existsSync(nested)) {
    for (const entry of readdirSync(nested)) {
      if (entry.startsWith('.')) continue;
      const entryDir = path.join(nested, entry);
      const children = entry.startsWith('@') ? readdirSync(entryDir).map((c) => path.join(entryDir, c)) : [entryDir];
      for (const child of children) names.push(...dependencyNames(child));
    }
  }
  return names;
}

/** The externals plus everything they depend on (resolved at the top level), by package name. */
function runtimeModuleClosure(): Set<string> {
  const keep = new Set<string>();
  const queue = [...RUNTIME_EXTERNALS];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (keep.has(name) || INSTALL_ONLY.has(name)) continue;
    const dir = path.join(__dirname, 'node_modules', name);
    if (!existsSync(path.join(dir, 'package.json'))) continue; // optional dependency not installed here
    keep.add(name);
    queue.push(...dependencyNames(dir));
  }
  return keep;
}

const runtimeModules = runtimeModuleClosure();

/**
 * Ship only the Vite build, package.json and the runtime externals. Pandoc,
 * agents and docs are added separately through extraResource.
 */
function ignoreForPackaging(file: string): boolean {
  if (file === '' || file === '/package.json' || file === '/node_modules') return false;
  if (file === '/.vite' || file.startsWith('/.vite/')) return false;
  const match = /^\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file);
  if (!match) return true;
  const name = match[1];
  if (name.startsWith('@') && !name.includes('/')) {
    // A scope directory such as /node_modules/@scope: keep it if a kept package lives in it.
    return ![...runtimeModules].some((kept) => kept.startsWith(`${name}/`));
  }
  if (!runtimeModules.has(name)) return true;
  // better-sqlite3's bundled SQLite sources are only needed to compile it.
  return /^\/node_modules\/better-sqlite3\/(deps|src)(\/|$)/.test(file);
}

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: 'Novel Engine',
    executableName: 'novel-engine',
    appBundleId: 'com.novel-engine.app',
    icon: './assets/icon', // .icns / .ico resolved per platform

    // Bundle these with the app
    extraResource: [
      './resources/pandoc',   // Pandoc binary
      './resources/export',   // Pandoc alignment filter + DOCX reference doc
      './agents',             // Agent .md definitions
      './docs',               // User guide for Helper agent
    ],

    // macOS signing (environment variables)
    ...(process.env.APPLE_ID && {
      osxSign: {},
      osxNotarize: {
        appleId: process.env.APPLE_ID,
        appleIdPassword: process.env.APPLE_PASSWORD,
        teamId: process.env.APPLE_TEAM_ID,
      },
    }),

    // Ship only what the app loads at runtime (see ignoreForPackaging).
    ignore: ignoreForPackaging,
  },

  makers: [
    // macOS
    new MakerZIP({}, ['darwin']),
    new MakerDMG({
      format: 'ULFO',
      icon: './assets/icon.icns',
      overwrite: true,
    }),

    // Windows
    new MakerSquirrel({
      name: 'NovelEngine',
      setupIcon: './assets/icon.ico',
      // Windows code signing (if cert available)
      ...(process.env.WINDOWS_CERTIFICATE_FILE && {
        certificateFile: process.env.WINDOWS_CERTIFICATE_FILE,
        certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD,
      }),
    }),

    // Linux — a single portable AppImage (replaces .deb/.rpm). On Wayland the
    // app relaunches itself with --ozone-platform=x11; see src/main/linuxDisplay.ts.
    new MakerAppImage({
      options: {
        name: 'novel-engine',
        productName: 'Novel Engine',
        genericName: 'AI Writing Tool',
        description: 'Multi-agent AI system for writing novels',
        categories: ['Office', 'TextEditor'],
        icon: './assets/icon.png',
      },
    }),
  ],

  // better-sqlite3 ships N-API prebuilds for every platform (prebuilds/*.node),
  // which load in Electron unchanged, so nothing needs compiling at package
  // time. (Its C sources are also excluded from the package; see above.)
  rebuildConfig: { onlyModules: [] },

  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        { entry: 'src/main/index.ts', config: 'vite.main.config.mts' },
        { entry: 'src/preload/index.ts', config: 'vite.preload.config.mts' },
      ],
      renderer: [
        { name: 'main_window', config: 'vite.renderer.config.mts' },
      ],
    }),
  ],
};

export default config;
