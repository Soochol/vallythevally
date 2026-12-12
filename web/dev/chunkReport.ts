import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";

export interface ChunkModule {
  readonly id: string;
  readonly bytes: number;
}

export interface ChunkRecord {
  readonly file: string;
  readonly name: string;
  readonly entry: boolean;
  readonly bytes: number;
  readonly gzipBytes: number;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly modules: readonly ChunkModule[];
}

export interface AssetRecord {
  readonly file: string;
  readonly bytes: number;
}

export interface ChunkReport {
  readonly chunks: readonly ChunkRecord[];
  readonly assets: readonly AssetRecord[];
}

export interface GroupTotal {
  readonly group: string;
  readonly bytes: number;
}

export interface PackagePlace {
  readonly group: string;
  readonly file: string;
  readonly bytes: number;
  readonly firstLoad: boolean;
}

const PACKAGE_MARK = "node_modules/";
export const TRACKED_PACKAGES: readonly string[] = ["@codemirror/", "lightweight-charts"];
const FILE_ROWS = 20;
const GROUP_ROWS = 40;
const LAZY_ROWS = 30;
const ASSET_ROWS = 15;

export function moduleGroup(id: string): string {
  const packageAt = id.lastIndexOf(PACKAGE_MARK);
  if (packageAt >= 0) {
    const parts = id.slice(packageAt + PACKAGE_MARK.length).split("/");
    return parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : (parts[0] ?? id);
  }
  const parts = id.split("/");
  if (parts[0] !== "src" || parts.length < 3) return id;
  return parts[1] === "features" && parts.length > 3 ? `src/features/${parts[2]}` : `src/${parts[1]}`;
}

export function staticClosure(report: ChunkReport, entryFile: string): ChunkRecord[] {
  const byFile = new Map(report.chunks.map((chunk) => [chunk.file, chunk]));
  const reached = new Map<string, ChunkRecord>();
  const waiting = [entryFile];
  while (waiting.length > 0) {
    const file = waiting.pop();
    const chunk = file === undefined ? undefined : byFile.get(file);
    if (chunk === undefined || reached.has(chunk.file)) continue;
    reached.set(chunk.file, chunk);
    waiting.push(...chunk.imports);
  }
  return [...reached.values()];
}

export function groupTotals(chunks: readonly ChunkRecord[]): GroupTotal[] {
  const totals = new Map<string, number>();
  for (const chunk of chunks) {
    for (const module of chunk.modules) {
      const group = moduleGroup(module.id);
      totals.set(group, (totals.get(group) ?? 0) + module.bytes);
    }
  }
  return [...totals].map(([group, bytes]) => ({ group, bytes })).sort((a, b) => b.bytes - a.bytes || a.group.localeCompare(b.group));
}

export function trackedPackagePlaces(report: ChunkReport, firstLoadFiles: ReadonlySet<string>): PackagePlace[] {
  const places: PackagePlace[] = [];
  for (const chunk of report.chunks) {
    for (const total of groupTotals([chunk])) {
      if (TRACKED_PACKAGES.some((name) => total.group.startsWith(name))) {
        places.push({ group: total.group, file: chunk.file, bytes: total.bytes, firstLoad: firstLoadFiles.has(chunk.file) });
      }
    }
  }
  return places.sort((a, b) => a.group.localeCompare(b.group) || a.file.localeCompare(b.file));
}

const kb = (bytes: number): string => (bytes / 1024).toFixed(1);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const bySizeDesc = <T extends { readonly bytes: number }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => b.bytes - a.bytes);

export interface FirstLoadBudget {
  readonly entry: string;
  readonly maxGzipKb: number;
}

export function firstLoadOverBudget(report: ChunkReport, budget: FirstLoadBudget): string | null {
  const entryChunk = report.chunks.find((chunk) => chunk.entry && chunk.name === budget.entry);
  if (entryChunk === undefined) return `상한을 건 진입 \`${budget.entry}\`이 빌드에 없다`;
  const gzipBytes = sum(staticClosure(report, entryChunk.file).map((chunk) => chunk.gzipBytes));
  return gzipBytes > budget.maxGzipKb * 1024
    ? `진입 \`${budget.entry}\`이 처음 받는 JS가 gzip ${kb(gzipBytes)} KB로 상한 ${budget.maxGzipKb.toFixed(1)} KB를 넘었다`
    : null;
}

export function summarize(report: ChunkReport): string {
  const lines = ["# 청크 보고", "", "청크 크기는 내보낸 파일 기준이고, 패키지·폴더 크기는 minify 전 모듈 크기의 합이다.", ""];
  const eager = new Set<string>();
  for (const entryChunk of report.chunks.filter((chunk) => chunk.entry)) {
    const closure = bySizeDesc(staticClosure(report, entryChunk.file));
    for (const chunk of closure) eager.add(chunk.file);
    lines.push(`## 진입 \`${entryChunk.name}\``, "");
    lines.push(`처음 받는 JS: 파일 ${closure.length}개, ${kb(sum(closure.map((chunk) => chunk.bytes)))} KB (gzip ${kb(sum(closure.map((chunk) => chunk.gzipBytes)))} KB)`, "");
    lines.push(`가장 큰 파일 ${Math.min(FILE_ROWS, closure.length)}개:`, "", "| 파일 | KB | gzip KB |", "|---|---:|---:|");
    for (const chunk of closure.slice(0, FILE_ROWS)) lines.push(`| \`${chunk.file}\` | ${kb(chunk.bytes)} | ${kb(chunk.gzipBytes)} |`);
    lines.push("", `### 처음 받는 JS에 든 것 (상위 ${GROUP_ROWS})`, "", "| 패키지·폴더 | KB |", "|---|---:|");
    for (const total of groupTotals(closure).slice(0, GROUP_ROWS)) lines.push(`| \`${total.group}\` | ${kb(total.bytes)} |`);
    lines.push("");
  }
  const lazy = bySizeDesc(report.chunks.filter((chunk) => !eager.has(chunk.file)));
  lines.push(`## 나중에 받는 청크 (${lazy.length}개 가운데 상위 ${LAZY_ROWS})`, "", "| 파일 | KB | gzip KB | 가장 큰 패키지·폴더 |", "|---|---:|---:|---|");
  for (const chunk of lazy.slice(0, LAZY_ROWS)) lines.push(`| \`${chunk.file}\` | ${kb(chunk.bytes)} | ${kb(chunk.gzipBytes)} | \`${groupTotals([chunk])[0]?.group ?? ""}\` |`);
  lines.push("", `## 추적 패키지 위치 (${TRACKED_PACKAGES.join(", ")})`, "", "| 패키지 | 파일 | KB | 받는 때 |", "|---|---|---:|---|");
  for (const place of trackedPackagePlaces(report, eager)) lines.push(`| \`${place.group}\` | \`${place.file}\` | ${kb(place.bytes)} | ${place.firstLoad ? "처음" : "나중"} |`);
  lines.push("", `## 그 밖의 자산 (상위 ${ASSET_ROWS})`, "", "| 파일 | KB |", "|---|---:|");
  for (const asset of bySizeDesc(report.assets).slice(0, ASSET_ROWS)) lines.push(`| \`${asset.file}\` | ${kb(asset.bytes)} |`);
  return `${lines.join("\n")}\n`;
}

const moduleId = (id: string, root: string): string => relative(root, id.replace(/^\0/, "").replace(/\?.*$/, "")).replaceAll("\\", "/");

export function chunkReport(outDir: string, budgets: readonly FirstLoadBudget[] = []): Plugin {
  return {
    name: "vally-chunk-report",
    apply: "build",
    generateBundle(_options, bundle) {
      const root = process.cwd();
      const chunks: ChunkRecord[] = [];
      const assets: AssetRecord[] = [];
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") {
          chunks.push({
            file: output.fileName,
            name: output.name,
            entry: output.isEntry,
            bytes: Buffer.byteLength(output.code),
            gzipBytes: gzipSync(output.code).byteLength,
            imports: output.imports,
            dynamicImports: output.dynamicImports,
            modules: Object.entries(output.modules).map(([id, module]) => ({ id: moduleId(id, root), bytes: module.renderedLength })),
          });
        } else {
          assets.push({ file: output.fileName, bytes: typeof output.source === "string" ? Buffer.byteLength(output.source) : output.source.byteLength });
        }
      }
      const report: ChunkReport = { chunks, assets };
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "chunks.json"), `${JSON.stringify(report, null, 1)}\n`);
      writeFileSync(join(outDir, "chunks.md"), summarize(report));
      const failures = budgets.map((budget) => firstLoadOverBudget(report, budget)).filter((failure) => failure !== null);
      if (failures.length > 0) this.error(failures.join("\n"));
    },
  };
}
