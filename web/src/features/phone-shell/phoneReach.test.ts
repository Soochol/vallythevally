import { expect, test } from "vitest";

const SOURCES = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });
const RELATIVE_IMPORT = /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g;
const PHONE_SCREEN = /\/features\/(?:phone[^/]*\/.+|[^/]+\/Phone[^/]+)\.tsx$/;
const DESKTOP_ONLY_SURFACES = ["/src/stores/alertCenter.ts", "/src/stores/customIndicatorPanel.ts", "/src/stores/indexSettingsPanel.ts"];

function resolveImport(from: string, specifier: string): string | undefined {
  const base = new URL(specifier, `file://${from}`).pathname;
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((path) => path in SOURCES);
}

const importsOf = (path: string): string[] =>
  [...(SOURCES[path] ?? "").matchAll(RELATIVE_IMPORT)].flatMap((match) => resolveImport(path, match[1] ?? "") ?? []);

function reachableFrom(starts: readonly string[]): Map<string, string | null> {
  const importedBy = new Map<string, string | null>(starts.map((path) => [path, null]));
  for (const path of importedBy.keys()) {
    for (const next of importsOf(path)) if (!importedBy.has(next)) importedBy.set(next, path);
  }
  return importedBy;
}

function chainTo(path: string, importedBy: ReadonlyMap<string, string | null>): string {
  const chain: string[] = [];
  for (let at: string | null = path; at !== null; at = importedBy.get(at) ?? null) chain.unshift(at);
  return chain.join(" → ");
}

test("휴대폰 화면은 PC 화면 틀만 그리는 표면을 여는 store에 닿지 않는다", () => {
  const screens = Object.keys(SOURCES).filter((path) => PHONE_SCREEN.test(path));
  expect(screens).toContain("/src/features/phone-home/screen.tsx");
  expect(screens).toContain("/src/features/board/PhonePostDetailView.tsx");
  expect(DESKTOP_ONLY_SURFACES.filter((path) => !(path in SOURCES))).toEqual([]);

  const importedBy = reachableFrom(screens);
  expect(DESKTOP_ONLY_SURFACES.filter((path) => importedBy.has(path)).map((path) => chainTo(path, importedBy))).toEqual([]);
});
