import { beforeEach, describe, expect, it } from "vitest";
import { noteRestSecondary, useFeedOriginStore } from "../../stores/feedOrigin";
import { SECONDARY_BANNER_DETAIL, SECONDARY_BANNER_TEXT } from "./feedOrigin";

const TRADES = { channel: "trades", venue: "combined", symbol: "005930" } as const;
const store = () => useFeedOriginStore.getState();

beforeEach(() => useFeedOriginStore.setState({ secondary: new Map(), restSecondary: false, dismissed: false }));

describe("보조 시세 배너 상태", () => {
  it("스트림이나 REST 중 하나라도 보조면 활성이다", () => {
    expect(store().secondary.size === 0 && !store().restSecondary).toBe(true);
    noteRestSecondary(true);
    expect(store().restSecondary).toBe(true);
    noteRestSecondary(false);
    store().apply({ type: "link", stream: TRADES, live: true, origin: "secondary", atMs: 1 });
    expect(store().secondary.size).toBe(1);
  });

  it("닫은 배너는 보조 시세가 모두 끝나면 다시 열린다", () => {
    noteRestSecondary(true);
    store().dismiss();
    expect(store().dismissed).toBe(true);
    noteRestSecondary(false);
    expect(store().dismissed).toBe(false);
  });

  it("보조 시세가 없을 때는 닫을 것이 없다", () => {
    store().dismiss();
    expect(store().dismissed).toBe(false);
  });

  it("배너 문구에 증권사 이름과 점검·장애 표현이 없다", () => {
    for (const text of [SECONDARY_BANNER_TEXT, SECONDARY_BANNER_DETAIL]) expect(text).not.toMatch(/키움|한투|점검|장애/);
    expect(SECONDARY_BANNER_TEXT).toContain("VI·프로그램·거래원 제외");
  });
});
