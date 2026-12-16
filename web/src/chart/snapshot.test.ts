import { afterEach, expect, test, vi } from "vitest";
import type { ShownVenue } from "../lib/venue";
import { composeSnapshot, snapshotFileName } from "./snapshot";
import type { ThemeTokens } from "./theme";

const takenAt = Date.UTC(2026, 10, 9, 14, 32) / 1000 - 32400;

afterEach(() => {
  vi.unstubAllGlobals();
});

test("파일 이름은 종목, 거래소, 봉 주기, 한국 시각이다", () => {
  expect(snapshotFileName("005930", "krx" as ShownVenue, "5m", takenAt)).toBe("005930_krx_5m_20261109-1432.png");
});

test("지수는 거래소를 빼고 이름을 짓는다", () => {
  expect(snapshotFileName("IDX:001", null, "D", takenAt)).toBe("IDX-001_D_20261109-1432.png");
});

test("composeSnapshot은 스냅샷 머리 띠에 봉 주기 글자를 그린다", () => {
  const drawnTexts: string[] = [];
  const fakeCtx = {
    font: "",
    fillStyle: "",
    textBaseline: "",
    measureText: (text: string) => ({ width: text.length * 8 }),
    fillRect: () => {},
    drawImage: () => {},
    scale: () => {},
    fillText: (text: string) => { drawnTexts.push(text); },
  };
  vi.stubGlobal("document", {
    createElement: () => ({ width: 0, height: 0, getContext: () => fakeCtx }),
  });

  const chart = { width: 800, height: 400 } as unknown as HTMLCanvasElement;
  const tokens = {
    fontFamily: "Pretendard",
    chartBg: "#0E1013",
    line: "#222",
    text: "#fff",
    text2: "#ccc",
    text3: "#999",
    up: "#f00",
    down: "#00f",
  } as unknown as ThemeTokens;

  composeSnapshot(
    chart,
    { name: "삼성전자", sub: "005930", venue: "통합", period: "5분", takenAt, legend: null, indicators: [] },
    tokens,
    1,
  );
  expect(drawnTexts).toContain("5분");

  drawnTexts.length = 0;
  composeSnapshot(
    chart,
    { name: "삼성전자", sub: "005930", venue: "통합", period: "일", takenAt, legend: null, indicators: [] },
    tokens,
    1,
  );
  expect(drawnTexts).toContain("일");
});
