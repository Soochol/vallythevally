import { afterEach, beforeEach } from "vitest";

const MAX_FIRST_READS_IN_TEST = 10;

interface VitestWorkerModules {
  readonly evaluatedModules: { readonly idToModuleMap: ReadonlyMap<string, unknown> };
}

function readSourceModules(): string[] {
  const worker = (globalThis as { __vitest_worker__?: VitestWorkerModules }).__vitest_worker__;
  if (!worker) throw new Error("Vitest가 읽은 모듈 목록을 찾을 수 없다. src/test/firstReadLimit.ts를 새 Vitest에 맞춘다.");
  return [...worker.evaluatedModules.idToModuleMap.keys()].filter((id) => id.includes("/src/") && !id.includes("/node_modules/"));
}

let readBefore: ReadonlySet<string> = new Set();

beforeEach(() => {
  readBefore = new Set(readSourceModules());
});

afterEach(() => {
  const firstReads = readSourceModules().filter((id) => !readBefore.has(id));
  if (firstReads.length <= MAX_FIRST_READS_IN_TEST) return;
  throw new Error(`시험 본문에서 src 모듈 ${firstReads.length}개를 처음 읽었다(상한 ${MAX_FIRST_READS_IN_TEST}개). 파일 머리에서 먼저 읽는다: ${firstReads[0]}`);
});
