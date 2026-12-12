export const LAYER_OF_FOLDER: Readonly<Record<string, number>> = Object.freeze({
  lib: 0,
  api: 0,
  wasm: 0,
  shell: 0,
  feed: 1,
  gateway: 1,
  vault: 1,
  "vault-client": 1,
  persist: 1,
  stores: 1,
  layout: 1,
  ui: 1,
  session: 1,
  styles: 1,
  chart: 2,
  journal: 2,
  "accumulate-engine": 2,
  replay: 2,
  features: 3,
  "public-mode": 4,
});

export const UNLAYERED_FOLDERS: readonly string[] = Object.freeze(["test"]);

const SOURCE_ROOT = "/src/";
const RELATIVE_IMPORT = /(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g;

function folderOf(path: string): string | undefined {
  if (!path.startsWith(SOURCE_ROOT)) return undefined;
  const parts = path.slice(SOURCE_ROOT.length).split("/");
  return parts.length > 1 ? parts[0] : undefined;
}

function resolveFrom(importer: string, specifier: string): string {
  const parts = importer.split("/").slice(0, -1);
  for (const step of specifier.split("/")) {
    if (step === "..") parts.pop();
    else if (step !== ".") parts.push(step);
  }
  return parts.join("/");
}

function layerOfPath(path: string, layerOf: Readonly<Record<string, number>>): number | undefined {
  const folder = folderOf(path);
  return folder === undefined ? undefined : layerOf[folder];
}

export function sourceFolders(paths: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const path of paths) {
    const folder = folderOf(path);
    if (folder !== undefined) folders.add(folder);
  }
  return [...folders].sort();
}

export function upwardImports(sources: Readonly<Record<string, string>>, layerOf: Readonly<Record<string, number>>): string[] {
  const found = new Set<string>();
  for (const [path, text] of Object.entries(sources)) {
    const layer = layerOfPath(path, layerOf);
    if (layer === undefined) continue;
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const targetPath = resolveFrom(path, match[1] ?? "");
      const targetLayer = layerOfPath(targetPath, layerOf);
      if (targetLayer !== undefined && targetLayer > layer) found.add(`${path.slice(SOURCE_ROOT.length)} -> ${folderOf(targetPath)}`);
    }
  }
  return [...found].sort();
}
