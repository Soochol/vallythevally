import { describe, expect, it } from "vitest";
import { sharePercent, speakSize } from "./dockSideSize";

describe("화면 읽기용 창 크기 글", () => {
  it("앞쪽 몫을 퍼센트로 반올림한다", () => {
    expect(sharePercent(1012, 398)).toBe(72);
    expect(sharePercent(0, 0)).toBe(0);
  });
  it("값에 픽셀과 퍼센트를 적는다", () => {
    expect(speakSize({ name: "차트", px: 1012 }, 72)).toBe("차트 1012픽셀, 72퍼센트");
    expect(speakSize({ name: null, px: 500 }, 50)).toBe("500픽셀, 50퍼센트");
  });
});
