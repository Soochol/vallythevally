export interface ProfileCallFrame {
  readonly functionName: string;
  readonly url: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}

export interface ProfileNode {
  readonly id: number;
  readonly callFrame: ProfileCallFrame;
  readonly children?: readonly number[];
}

export interface CpuProfile {
  readonly nodes: readonly ProfileNode[];
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

export interface RawSourceMap {
  readonly sources: readonly string[];
  readonly sourcesContent?: readonly (string | null)[];
  readonly names?: readonly string[];
  readonly mappings: string;
}

interface Segment {
  readonly generatedColumn: number;
  readonly sourceIndex: number;
  readonly sourceLine: number;
  readonly sourceColumn: number;
  readonly nameIndex: number;
}

export interface OriginalFrame {
  readonly file: string;
  readonly line: number;
  readonly name: string;
}

export interface SourceMapIndex {
  originalFrame(frame: ProfileCallFrame): OriginalFrame | null;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_VALUE = new Map<string, number>([...BASE64].map((character, index) => [character, index]));

function decodeVlqRun(text: string): number[] {
  const values: number[] = [];
  let shift = 0;
  let accumulated = 0;
  for (const character of text) {
    const digit = BASE64_VALUE.get(character);
    if (digit === undefined) throw new Error(`source map mappings에 base64가 아닌 글자가 있다: ${character}`);
    accumulated += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    values.push(accumulated & 1 ? -(accumulated >> 1) : accumulated >> 1);
    accumulated = 0;
    shift = 0;
  }
  return values;
}

function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let sourceIndex = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let nameIndex = 0;
  for (const lineText of mappings.split(";")) {
    const segments: Segment[] = [];
    let generatedColumn = 0;
    if (lineText !== "") {
      for (const segmentText of lineText.split(",")) {
        const fields = decodeVlqRun(segmentText);
        generatedColumn += fields[0] ?? 0;
        if (fields.length < 4) continue;
        sourceIndex += fields[1]!;
        sourceLine += fields[2]!;
        sourceColumn += fields[3]!;
        if (fields.length >= 5) nameIndex += fields[4]!;
        segments.push({ generatedColumn, sourceIndex, sourceLine, sourceColumn, nameIndex: fields.length >= 5 ? nameIndex : -1 });
      }
    }
    lines.push(segments);
  }
  return lines;
}

function segmentAtOrBefore(segments: readonly Segment[], column: number): Segment | null {
  let low = 0;
  let high = segments.length - 1;
  let found: Segment | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const segment = segments[middle]!;
    if (segment.generatedColumn <= column) {
      found = segment;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

export function repositoryPathOf(mapSource: string): string {
  const normalized = mapSource.replace(/\\/g, "/");
  const dependency = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?([^?]*)$/.exec(normalized);
  if (dependency) return `node_modules/${dependency[1]}`;
  const own = /(?:^|\/)(src\/[^?]*)$/.exec(normalized);
  return own ? own[1]! : normalized;
}

const DECLARED_NAME = /(?:function\s*\*?\s*|(?:const|let|var)\s+|^\s*(?:async\s+)?)([A-Za-z_$][\w$]*)/;

function declaredNameNear(sourceText: string | null | undefined, line: number, column: number, fallback: string): string {
  const text = sourceText?.split("\n")[line];
  if (text === undefined) return fallback || "(anonymous)";
  const fromColumn = DECLARED_NAME.exec(text.slice(column));
  if (fromColumn) return fromColumn[1]!;
  const whole = DECLARED_NAME.exec(text);
  return whole ? whole[1]! : fallback || "(anonymous)";
}

export function indexSourceMap(map: RawSourceMap): SourceMapIndex {
  const lines = decodeMappings(map.mappings);
  return {
    originalFrame(frame) {
      const segments = lines[frame.lineNumber];
      if (!segments) return null;
      const segment = segmentAtOrBefore(segments, frame.columnNumber);
      if (!segment) return null;
      const source = map.sources[segment.sourceIndex];
      if (source === undefined) return null;
      const mappedName = segment.nameIndex >= 0 ? map.names?.[segment.nameIndex] : undefined;
      const name = mappedName ?? declaredNameNear(map.sourcesContent?.[segment.sourceIndex], segment.sourceLine, segment.sourceColumn, frame.functionName);
      return { file: repositoryPathOf(source), line: segment.sourceLine + 1, name };
    },
  };
}

export type SourceMapLoader = (scriptUrl: string) => SourceMapIndex | null;

export interface FunctionCost {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly ownMs: number;
  readonly inclusiveMs: number;
}

export interface ProfileSummary {
  readonly scriptMs: number;
  readonly similarInclusiveMs: number;
  readonly similarOwnMs: number;
  readonly similarSelfMs: number;
  readonly attributedShare: number;
  readonly similarFunctions: readonly FunctionCost[];
  readonly topFunctions: readonly FunctionCost[];
}

export interface SummarizeOptions {
  readonly isPatternCode: (file: string) => boolean;
  readonly isHarnessFrame: (frame: ProfileCallFrame) => boolean;
  readonly loadSourceMap: SourceMapLoader;
}

const NON_SCRIPT_NAMES = new Set(["(root)", "(idle)", "(program)", "(garbage collector)"]);

export function sampleDurationsMs(profile: CpuProfile): number[] {
  return profile.samples.map((_, index) => ((profile.timeDeltas[index + 1] ?? 0) as number) / 1000);
}

export function summarizeProfile(profile: CpuProfile, options: SummarizeOptions): ProfileSummary {
  const parentOf = new Map<number, number>();
  const nodeOf = new Map<number, ProfileNode>();
  for (const node of profile.nodes) {
    nodeOf.set(node.id, node);
    for (const child of node.children ?? []) parentOf.set(child, node.id);
  }
  const originalOf = new Map<number, OriginalFrame | null>();
  const originalFrameOf = (node: ProfileNode): OriginalFrame | null => {
    if (originalOf.has(node.id)) return originalOf.get(node.id)!;
    const index = node.callFrame.url === "" ? null : options.loadSourceMap(node.callFrame.url);
    const frame = index ? index.originalFrame(node.callFrame) : null;
    originalOf.set(node.id, frame);
    return frame;
  };
  const isPatternNode = (node: ProfileNode): boolean => {
    const original = originalFrameOf(node);
    return original !== null && options.isPatternCode(original.file);
  };
  const hasUrl = (node: ProfileNode): boolean => node.callFrame.url !== "";

  const durations = sampleDurationsMs(profile);
  let scriptMs = 0;
  let resolvedMs = 0;
  let urlMs = 0;
  let similarInclusiveMs = 0;
  let similarOwnMs = 0;
  let similarSelfMs = 0;
  const own = new Map<string, { frame: OriginalFrame; ownMs: number; inclusiveMs: number }>();
  const costOf = (node: ProfileNode, fallbackName: string) => {
    const frame = originalFrameOf(node) ?? { file: node.callFrame.url || "(native)", line: node.callFrame.lineNumber + 1, name: fallbackName };
    const key = `${frame.file}:${frame.line}:${frame.name}`;
    let entry = own.get(key);
    if (!entry) {
      entry = { frame, ownMs: 0, inclusiveMs: 0 };
      own.set(key, entry);
    }
    return entry;
  };

  profile.samples.forEach((nodeId, index) => {
    const leaf = nodeOf.get(nodeId);
    const duration = durations[index]!;
    if (!leaf || NON_SCRIPT_NAMES.has(leaf.callFrame.functionName)) return;
    const stack: ProfileNode[] = [];
    for (let id: number | undefined = nodeId; id !== undefined; id = parentOf.get(id)) {
      const node = nodeOf.get(id);
      if (node) stack.push(node);
    }
    if (stack.some((node) => options.isHarnessFrame(node.callFrame))) return;
    scriptMs += duration;
    if (hasUrl(leaf)) {
      urlMs += duration;
      if (originalFrameOf(leaf)) resolvedMs += duration;
    }
    const nearestScript = stack.find(hasUrl);
    const pattern = stack.filter(isPatternNode);
    if (pattern.length > 0) similarInclusiveMs += duration;
    if (nearestScript && isPatternNode(nearestScript)) similarOwnMs += duration;
    if (isPatternNode(leaf)) similarSelfMs += duration;
    costOf(nearestScript ?? leaf, leaf.callFrame.functionName || "(anonymous)").ownMs += duration;
    const seen = new Set<string>();
    for (const node of stack) {
      if (!hasUrl(node)) continue;
      const entry = costOf(node, node.callFrame.functionName || "(anonymous)");
      const key = `${entry.frame.file}:${entry.frame.line}:${entry.frame.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entry.inclusiveMs += duration;
    }
  });

  const toCost = (entry: { frame: OriginalFrame; ownMs: number; inclusiveMs: number }): FunctionCost => ({
    name: entry.frame.name,
    file: entry.frame.file,
    line: entry.frame.line,
    ownMs: entry.ownMs,
    inclusiveMs: entry.inclusiveMs,
  });
  const all = [...own.values()];
  const byOwn = (left: FunctionCost, right: FunctionCost) => right.ownMs - left.ownMs || right.inclusiveMs - left.inclusiveMs;
  return {
    scriptMs,
    similarInclusiveMs,
    similarOwnMs,
    similarSelfMs,
    attributedShare: urlMs === 0 ? 0 : resolvedMs / urlMs,
    similarFunctions: all.filter((entry) => options.isPatternCode(entry.frame.file)).map(toCost).sort(byOwn),
    topFunctions: all.map(toCost).sort(byOwn).slice(0, 12),
  };
}
