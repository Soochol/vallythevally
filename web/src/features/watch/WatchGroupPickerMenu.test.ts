import { expect, test } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { symbolMembershipHint } from "./WatchGroupPickerMenu";

const LISTS: readonly Watchlist[] = [
  {
    id: "base",
    name: "기본",
    symbols: ["005930", "000660", "035420"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
      { id: "g2", name: "AI", symbols: ["000660"] },
      { id: "g3", name: "기타", symbols: ["035420"] },
    ],
  },
  {
    id: "day",
    name: "단타",
    symbols: ["051910"],
    groups: [{ id: "d1", name: "돌파", symbols: ["051910"] }],
  },
];

test("소속 힌트는 활성 목록 우선으로 그룹 이름과 개수를 요약한다", () => {
  expect(symbolMembershipHint(LISTS, "base", "005930")).toBe("반도체 ▸");
  expect(symbolMembershipHint(LISTS, "base", "000660")).toBe("반도체 외 1 ▸");
  expect(symbolMembershipHint(LISTS, "base", "035420")).toBe("기타 ▸");
  expect(symbolMembershipHint(LISTS, "base", "051910")).toBe("돌파 ▸");
  expect(symbolMembershipHint(LISTS, "base", "999999")).toBe("▸");
});
