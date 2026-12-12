import { expect, test } from "vitest";
import { type ChunkRecord, type ChunkReport, firstLoadOverBudget, groupTotals, moduleGroup, staticClosure, summarize, trackedPackagePlaces } from "./chunkReport.ts";

const chunk = (file: string, fields: Partial<ChunkRecord>): ChunkRecord => ({
  file,
  name: file,
  entry: false,
  bytes: 0,
  gzipBytes: 0,
  imports: [],
  dynamicImports: [],
  modules: [],
  ...fields,
});

const REPORT: ChunkReport = {
  chunks: [
    chunk("assets/index.js", {
      name: "main",
      entry: true,
      bytes: 4096,
      gzipBytes: 1024,
      imports: ["assets/shared.js"],
      dynamicImports: ["assets/order.js"],
      modules: [
        { id: "src/features/grid/ChartCell.tsx", bytes: 300 },
        { id: "src/features/grid/cellError.ts", bytes: 100 },
        { id: "src/stores/layout.ts", bytes: 250 },
      ],
    }),
    chunk("assets/shared.js", {
      bytes: 2048,
      gzipBytes: 512,
      imports: ["assets/index.js"],
      modules: [
        { id: "node_modules/.pnpm/react@19.3.1/node_modules/react/index.js", bytes: 900 },
        { id: "node_modules/.pnpm/lightweight-charts@5.1.0/node_modules/lightweight-charts/dist/index.js", bytes: 600 },
      ],
    }),
    chunk("assets/order.js", { bytes: 1024, gzipBytes: 256, imports: ["assets/shared.js"], modules: [{ id: "src/features/order/OrderWindow.tsx", bytes: 700 }] }),
    chunk("assets/backtest.js", {
      bytes: 512,
      gzipBytes: 128,
      modules: [
        { id: "node_modules/.pnpm/@codemirror+view@6.44.2/node_modules/@codemirror/view/dist/index.js", bytes: 200 },
        { id: "node_modules/.pnpm/@codemirror+state@6.6.0/node_modules/@codemirror/state/dist/index.js", bytes: 100 },
      ],
    }),
  ],
  assets: [{ file: "assets/index.css", bytes: 3072 }],
};

test("모듈을 패키지·기능 폴더·최상위 폴더로 묶는다", () => {
  expect(moduleGroup("node_modules/.pnpm/react@19.3.1/node_modules/react/index.js")).toBe("react");
  expect(moduleGroup("node_modules/.pnpm/@codemirror+view@6.44.2/node_modules/@codemirror/view/dist/index.js")).toBe("@codemirror/view");
  expect(moduleGroup("src/features/order/ladder/Row.tsx")).toBe("src/features/order");
  expect(moduleGroup("src/features/icons.tsx")).toBe("src/features");
  expect(moduleGroup("src/chart/time.ts")).toBe("src/chart");
  expect(moduleGroup("src/App.tsx")).toBe("src/App.tsx");
});

test("처음 받는 JS는 진입 청크와 정적으로 이어진 청크뿐이다", () => {
  expect(staticClosure(REPORT, "assets/index.js").map((entry) => entry.file).sort()).toEqual(["assets/index.js", "assets/shared.js"]);
});

test("패키지·폴더별 합계를 큰 순서로 낸다", () => {
  expect(groupTotals(staticClosure(REPORT, "assets/index.js"))).toEqual([
    { group: "react", bytes: 900 },
    { group: "lightweight-charts", bytes: 600 },
    { group: "src/features/grid", bytes: 400 },
    { group: "src/stores", bytes: 250 },
  ]);
});

test("요약은 처음 받는 크기와 나중에 받는 청크를 가른다", () => {
  const text = summarize(REPORT);
  expect(text).toContain("처음 받는 JS: 파일 2개, 6.0 KB (gzip 1.5 KB)");
  expect(text).toContain("| `src/features/grid` | 0.4 |");
  expect(text).toContain("## 나중에 받는 청크 (2개 가운데");
  expect(text).toContain("| `assets/order.js` | 1.0 | 0.3 | `src/features/order` |");
  expect(text).toContain("| `assets/index.css` | 3.0 |");
});

test("추적 패키지는 하위 패키지마다 든 청크와 처음·나중을 이름으로 낸다", () => {
  const firstLoad = new Set(staticClosure(REPORT, "assets/index.js").map((entry) => entry.file));
  expect(trackedPackagePlaces(REPORT, firstLoad)).toEqual([
    { group: "@codemirror/state", file: "assets/backtest.js", bytes: 100, firstLoad: false },
    { group: "@codemirror/view", file: "assets/backtest.js", bytes: 200, firstLoad: false },
    { group: "lightweight-charts", file: "assets/shared.js", bytes: 600, firstLoad: true },
  ]);
  const text = summarize(REPORT);
  expect(text).toContain("| `@codemirror/state` | `assets/backtest.js` | 0.1 | 나중 |");
  expect(text).toContain("| `lightweight-charts` | `assets/shared.js` | 0.6 | 처음 |");
  expect(text).not.toContain("묶음");
});

test("처음 받는 JS의 gzip 크기가 상한을 넘으면 넘은 양을 알린다", () => {
  expect(firstLoadOverBudget(REPORT, { entry: "main", maxGzipKb: 2 })).toBeNull();
  expect(firstLoadOverBudget(REPORT, { entry: "main", maxGzipKb: 1 })).toBe("진입 `main`이 처음 받는 JS가 gzip 1.5 KB로 상한 1.0 KB를 넘었다");
  expect(firstLoadOverBudget(REPORT, { entry: "phone", maxGzipKb: 1 })).toBe("상한을 건 진입 `phone`이 빌드에 없다");
});
