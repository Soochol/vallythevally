import forbidden from "./forbiddenPublicCopy.json" with { type: "json" };

export const FORBIDDEN_PUBLIC_COPY_TERMS: readonly string[] = forbidden.map((entry) => entry.term);

export const FORBIDDEN_PUBLIC_COPY = new RegExp(FORBIDDEN_PUBLIC_COPY_TERMS.join("|"));

export interface PublicCopyViolation {
  readonly group: string;
  readonly text: string;
  readonly match: string;
}

export interface CopyModuleRegistryGaps {
  readonly unregistered: readonly string[];
  readonly missingChecked: readonly string[];
  readonly missingAllowlisted: readonly string[];
  readonly overlap: readonly string[];
}

export interface SourceSnippet {
  readonly path: string;
  readonly text: string;
}

const DUPLICATE_FORBIDDEN_PATTERN = /(?:FORBIDDEN_WORDS\s*=\s*\/|\/[^/\n]*키움[^/\n]*한투[^/\n]*점검)/;

export function findForbiddenPublicCopy(text: string): string | null {
  return FORBIDDEN_PUBLIC_COPY.exec(text)?.[0] ?? null;
}

export function findPublicCopyViolations(groups: readonly (readonly [string, readonly string[]])[]): readonly PublicCopyViolation[] {
  const violations: PublicCopyViolation[] = [];
  for (const [group, texts] of groups) {
    for (const text of texts) {
      const match = findForbiddenPublicCopy(text);
      if (match !== null) violations.push({ group, text, match });
    }
  }
  return violations;
}

export function collectExportedStrings(value: unknown, seen: Set<unknown> = new Set()): readonly string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null || value instanceof RegExp) return [];
  if (seen.has(value)) return [];
  seen.add(value);
  const entries = Array.isArray(value) ? value : Object.values(value);
  const strings: string[] = [];
  for (const entry of entries) {
    strings.push(...collectExportedStrings(entry, seen));
  }
  return strings;
}

export function findCopyModuleRegistryGaps(
  discovered: readonly string[],
  allSources: ReadonlySet<string>,
  checked: ReadonlySet<string>,
  allowlisted: ReadonlySet<string>,
): CopyModuleRegistryGaps {
  return {
    unregistered: discovered.filter((path) => !checked.has(path) && !allowlisted.has(path)).sort(),
    missingChecked: [...checked].filter((path) => !allSources.has(path)).sort(),
    missingAllowlisted: [...allowlisted].filter((path) => !allSources.has(path)).sort(),
    overlap: [...checked].filter((path) => allowlisted.has(path)).sort(),
  };
}

export function findDuplicateForbiddenDefinitions(sources: readonly SourceSnippet[], canonicalPath: string): readonly string[] {
  return sources
    .filter(({ path, text }) => path !== canonicalPath && DUPLICATE_FORBIDDEN_PATTERN.test(text))
    .map(({ path }) => path)
    .sort();
}
