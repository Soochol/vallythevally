import { describe, expect, it } from "vitest";
import { demandFromTab, demandOfTabs, demandToEngine, demandToWorker, NO_DEMAND, sameDemand, type SymbolDemand } from "./symbolDemand";

const DEMAND: SymbolDemand = { windows: ["005930"], watched: ["000660"], held: ["035420"], books: ["005930"], venueBooks: [{ symbol: "005930", venue: "nxt" }] };

describe("종목 수요", () => {
  it("탭이 보낸 명령을 다시 읽으면 같은 수요다", () => {
    expect(demandFromTab(demandToWorker({ demand: DEMAND, hidden: false }))).toEqual(DEMAND);
    expect(demandFromTab(demandToWorker({ demand: NO_DEMAND, hidden: true }))).toEqual(NO_DEMAND);
  });

  it("창 수를 적지 않은 탭 명령은 모두 관심종목으로 읽는다", () => {
    expect(demandFromTab({ type: "want_symbols", symbols: ["005930"] })).toEqual({ ...NO_DEMAND, watched: ["005930"] });
  });

  it("엔진 명령은 모두 창 종목이면 창 수를 적지 않고, 창이 없으면 0을 적는다", () => {
    expect(demandToEngine({ ...NO_DEMAND, windows: ["005930"] })).toEqual({ type: "want_symbols", symbols: ["005930"] });
    expect(demandToEngine({ ...NO_DEMAND, watched: ["005930"] })).toEqual({ type: "want_symbols", symbols: ["005930"], windows: 0 });
  });

  it("가려진 탭의 관심종목은 떠난 종목으로, 창 종목은 창 종목으로 합친다", () => {
    expect(demandOfTabs([{ demand: DEMAND, hidden: true }, { demand: { ...NO_DEMAND, windows: ["000270"], watched: ["005930"] }, hidden: false }])).toEqual({
      windows: ["000270", "005930"], watched: [], held: ["000660", "035420"], books: ["005930"], venueBooks: [{ symbol: "005930", venue: "nxt" }],
    });
  });

  it("창과 관심종목의 경계만 달라도 다른 수요다", () => {
    expect(sameDemand(DEMAND, { ...DEMAND })).toBe(true);
    expect(sameDemand({ ...NO_DEMAND, windows: ["005930"] }, { ...NO_DEMAND, watched: ["005930"] })).toBe(false);
  });
});
