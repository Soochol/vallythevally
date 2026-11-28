import { expect, test } from "vitest";
import { PERIODS } from "../../lib/symbol";
import { periodGroup } from "./periodGroup";

test("every period maps only to itself", () => {
  for (const period of PERIODS) expect(periodGroup(period)).toEqual([period]);
});
