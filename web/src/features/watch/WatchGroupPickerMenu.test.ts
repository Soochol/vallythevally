import { expect, test } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { symbolMembershipHint } from "./WatchGroupPickerMenu";

const LIST: Watchlist = {
  id: "base",
  name: "기본",
  symbols: ["005930", "000660", "035420"],
  groups: [
    { id: "g1", name: "반도체", symbols: ["005930", "000660"] },
    { id: "g2", name: "AI", symbols: ["000660"] },
    { id: "g3", name: "기타", symbols: ["035420"] },
  ],
};

test("소속 힌트는 그룹 이름과 개수를 요약한다", () => {
  expect(symbolMembershipHint(LIST, "005930")).toBe("반도체 ▸");
  expect(symbolMembershipHint(LIST, "000660")).toBe("반도체 외 1 ▸");
  expect(symbolMembershipHint(LIST, "035420")).toBe("기타 ▸");
  expect(symbolMembershipHint(LIST, "999999")).toBe("▸");
});
