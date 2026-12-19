import { expect, test } from "vitest";
import { indexSourceMap, repositoryPathOf, summarizeProfile, type CpuProfile, type RawSourceMap, type SummarizeOptions } from "./cpuProfile";

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeVlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let encoded = "";
  do {
    let digit = rest & 31;
    rest >>= 5;
    if (rest > 0) digit |= 32;
    encoded += BASE64[digit];
  } while (rest > 0);
  return encoded;
}

const segment = (...fields: number[]) => fields.map(encodeVlq).join("");

const MAP: RawSourceMap = {
  sources: ["../../../../web/src/features/similar/chartBridge.ts", "../../../../web/node_modules/.pnpm/react@19/node_modules/react/index.js"],
  sourcesContent: ["// header\nexport function findDateIndices(bars) {\n  return bars;\n}\n", "function render() {}\n"],
  names: [],
  mappings: [segment(0, 0, 0, 0), segment(20, 0, 1, 7), segment(10, 1, -1, -7)].join(",").replace(/^/, ""),
};

const CHUNK = "http://host/assets/main-abc.js";

const options = (patternFiles: readonly string[]): SummarizeOptions => ({
  isPatternCode: (file) => patternFiles.includes(file),
  isHarnessFrame: (frame) => frame.functionName.startsWith("__perfHarness"),
  loadSourceMap: (url) => (url === CHUNK ? indexSourceMap(MAP) : null),
});

const frame = (functionName: string, columnNumber: number, url = CHUNK) => ({ functionName, url, lineNumber: 0, columnNumber });

const PROFILE: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame("(root)", 0, ""), children: [2, 6, 7] },
    { id: 2, callFrame: frame("t", 31), children: [3] },
    { id: 3, callFrame: frame("a", 21), children: [4] },
    { id: 4, callFrame: frame("toISOString", 0, ""), children: [] },
    { id: 6, callFrame: frame("(idle)", 0, "") },
    { id: 7, callFrame: frame("__perfHarnessTick", 0, ""), children: [8] },
    { id: 8, callFrame: frame("a", 21) },
  ],
  samples: [3, 4, 2, 6, 8, 3, 6],
  timeDeltas: [0, 1000, 1000, 1000, 1000, 1000, 1000],
};

test("source map 위치를 원래 파일·줄·함수 이름으로 되돌린다", () => {
  const index = indexSourceMap(MAP);
  expect(index.originalFrame(frame("x", 21))).toEqual({ file: "src/features/similar/chartBridge.ts", line: 2, name: "findDateIndices" });
  expect(index.originalFrame(frame("x", 31))).toEqual({ file: "node_modules/react/index.js", line: 1, name: "render" });
  expect(index.originalFrame({ ...frame("x", 21), lineNumber: 9 })).toBeNull();
});

test("저장소 경로와 의존성 경로를 가른다", () => {
  expect(repositoryPathOf("../../web/src/stores/similar.ts")).toBe("src/stores/similar.ts");
  expect(repositoryPathOf("../node_modules/.pnpm/zustand@5/node_modules/zustand/esm/index.mjs")).toBe("node_modules/zustand/esm/index.mjs");
});

test("유사 패턴 코드의 자기·직접·포함 시간과 시험 도구 표본 제외", () => {
  const summary = summarizeProfile(PROFILE, options(["src/features/similar/chartBridge.ts"]));
  expect(summary.scriptMs).toBe(4);
  expect(summary.similarSelfMs).toBe(2);
  expect(summary.similarOwnMs).toBe(3);
  expect(summary.similarInclusiveMs).toBe(3);
  expect(summary.similarFunctions).toHaveLength(1);
  expect(summary.similarFunctions[0]).toMatchObject({ name: "findDateIndices", file: "src/features/similar/chartBridge.ts", ownMs: 3, inclusiveMs: 3 });
});

test("유사 패턴 파일이 없으면 유사 시간은 0이다", () => {
  const summary = summarizeProfile(PROFILE, options([]));
  expect(summary.similarInclusiveMs).toBe(0);
  expect(summary.similarFunctions).toEqual([]);
  expect(summary.attributedShare).toBe(1);
});
