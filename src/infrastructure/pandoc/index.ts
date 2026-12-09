import path from 'node:path';
import os from 'node:os';

/**
 * Resolve the path to the bundled Pandoc binary based on the current platform and architecture.
 *
 * In development, `resourcesPath` points to the project root (via `app.getAppPath()`).
 * In production, it points to `process.resourcesPath` inside the packaged app.
 *
 * Expected layout: `{resourcesPath}/pandoc/pandoc-{platform}-{arch}[.exe]`
 */
export function resolvePandocPath(resourcesPath: string): string {
  const platform = os.platform();
  const arch = os.arch();
  const ext = platform === 'win32' ? '.exe' : '';
  return path.join(resourcesPath, 'pandoc', `pandoc-${platform}-${arch}${ext}`);
}

/** Pandoc export add-ons shipped with the app (see resources/export/). */
export interface PandocExportAssets {
  /** Lua filter that turns alignment divs and legacy <p align> into aligned paragraphs. */
  luaFilter: string;
  /** DOCX reference document: Pandoc's default plus the alignment paragraph styles. */
  referenceDoc: string;
}

/** Resolve the export add-ons; same resourcesPath convention as {@link resolvePandocPath}. */
export function resolvePandocExportAssets(resourcesPath: string): PandocExportAssets {
  const dir = path.join(resourcesPath, 'export');
  return { luaFilter: path.join(dir, 'alignment.lua'), referenceDoc: path.join(dir, 'reference.docx') };
}
