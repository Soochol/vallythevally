import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { HeatmapBoard } from "../api/generated/HeatmapBoard";
import { heatmapBoardQuery } from "./heatmapBoard";

const emptyBoard = (source: HeatmapBoard["source"]): HeatmapBoard => ({
  revision: 0,
  order: "rate",
  asOf: null,
  source,
  catalog: null,
  themes: [],
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("heatmapBoardQuery 기본 source는 mine이며 URL에 source 쿼리를 붙이지 않는다", async () => {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      requested.push(String(input));
      return Response.json(emptyBoard("mine"));
    }),
  );

  const options = heatmapBoardQuery("combined", "rate", true);
  expect(options.queryKey).toEqual(["heatmap-board", "combined", "rate", "mine"]);

  const client = new QueryClient();
  const board = await client.fetchQuery(options);
  client.clear();

  expect(requested).toEqual(["/api/heatmap/board?venue=combined&order=rate"]);
  expect(board.source).toBe("mine");
});

test("heatmapBoardQuery source가 kiwoom이면 queryKey 끝에 kiwoom을 두고 URL에 source=kiwoom을 붙인다", async () => {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      requested.push(String(input));
      return Response.json(emptyBoard("kiwoom"));
    }),
  );

  const options = heatmapBoardQuery("combined", "rate", true, "kiwoom");
  expect(options.queryKey).toEqual(["heatmap-board", "combined", "rate", "kiwoom"]);

  const client = new QueryClient();
  const board = await client.fetchQuery(options);
  client.clear();

  expect(requested).toEqual(["/api/heatmap/board?venue=combined&order=rate&source=kiwoom"]);
  expect(board.source).toBe("kiwoom");
});

test("heatmapBoardQuery placeholderData는 같은 source만 유지하고 다른 source는 버린다", () => {
  const mineBoard = emptyBoard("mine");
  const kiwoomBoard = emptyBoard("kiwoom");
  const minePlaceholder = heatmapBoardQuery("combined", "rate", true, "mine").placeholderData;
  const kiwoomPlaceholder = heatmapBoardQuery("combined", "rate", true, "kiwoom").placeholderData;
  if (typeof minePlaceholder !== "function" || typeof kiwoomPlaceholder !== "function") {
    throw new Error("placeholderData must be a function");
  }

  expect(minePlaceholder(mineBoard, undefined)).toBe(mineBoard);
  expect(minePlaceholder(kiwoomBoard, undefined)).toBeUndefined();
  expect(kiwoomPlaceholder(kiwoomBoard, undefined)).toBe(kiwoomBoard);
  expect(kiwoomPlaceholder(mineBoard, undefined)).toBeUndefined();
});
