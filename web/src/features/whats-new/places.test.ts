import { describe, expect, it } from "vitest";
import { RELEASE_PLACES } from "./places";
import listed from "./releasePlaces.json";

describe("releasePlaces.json", () => {
  it("배포가 글을 쓸 때 고르는 화면이 실제로 열 수 있는 화면과 같다", () => {
    expect(listed).toEqual(Object.fromEntries(RELEASE_PLACES.map(({ id, label }) => [id, label])));
  });
});
