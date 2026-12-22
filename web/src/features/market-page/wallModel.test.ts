import { expect, it } from "vitest";
import { bucketIndexOf } from "./wallModel";

it("등락률 경계값은 서버 구간과 같은 칸에 든다", () => {
  expect([-10, -5, -2, -0.5, 0.5, 2, 5, 10].map(bucketIndexOf)).toEqual([0, 1, 2, 4, 4, 6, 7, 8]);
  expect([-10.01, -9.99, -0.51, 0, 0.51, 9.99, 30].map(bucketIndexOf)).toEqual([0, 1, 3, 4, 5, 7, 8]);
});
