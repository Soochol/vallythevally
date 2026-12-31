import { expect, test } from "vitest";
import type { EtfOwnership } from "../../../api/generated/EtfOwnership";
import { ownershipStory } from "./ownershipStory";

const OWNERSHIP: EtfOwnership = { since: "2026-12-01", asOf: "2026-12-30", heldPct: 3.24, changePoints: 0.4, cause: "investors" };

test.each([
  [{}, "ETF 전체가 쥔 몫은 3.2%이고, 12월 1일보다 0.4%p 늘었습니다. 가장 큰 원인은 ETF에 투자자 돈이 들어온 것입니다."],
  [{ changePoints: -0.4, cause: "managers" }, "ETF 전체가 쥔 몫은 3.2%이고, 12월 1일보다 0.4%p 줄었습니다. 가장 큰 원인은 운용역이 덜어낸 것입니다."],
  [{ cause: null }, "ETF 전체가 쥔 몫은 3.2%이고, 12월 1일보다 0.4%p 늘었습니다."],
  [{ changePoints: 0.02 }, "ETF 전체가 쥔 몫은 3.2%이고, 12월 1일과 거의 같습니다."],
] satisfies [Partial<EtfOwnership>, string][])("쥔 몫 %j를 문장으로 말한다", (patch, story) => {
  expect(ownershipStory({ ...OWNERSHIP, ...patch })).toBe(story);
});
