import { describe, expect, it } from "vitest";
import { leadRestAfter, riverArrivalAt, type ArrivalInput } from "./riverArrival";

const DISTANCE = 832;
const LANDED_Y = 216;

const at = (scrolled: number): ArrivalInput => ({
  scrolled,
  distance: DISTANCE,
  stage: { width: 1_424, height: 832 },
  slot: { x: 12, y: LANDED_Y + DISTANCE - scrolled, width: 1_400, height: 522 },
});

const screenBox = (input: ArrivalInput) => {
  const arrival = riverArrivalAt(input, false)!;
  const left = input.slot.x + arrival.x;
  const top = input.slot.y + arrival.y;
  return { left, top, right: left + input.slot.width * arrival.scaleX, bottom: top + input.slot.height * arrival.scaleY };
};

describe("홈 첫 화면에서 제자리로 가는 강", () => {
  it("맨 위에서는 화면을 가득 덮고 이름표를 숨긴다", () => {
    const box = screenBox(at(0));
    expect(box.left).toBeLessThanOrEqual(0);
    expect(box.top).toBeLessThanOrEqual(0);
    expect(box.right).toBeGreaterThanOrEqual(1_424);
    expect(box.bottom).toBeGreaterThanOrEqual(832);
    expect(riverArrivalAt(at(0), false)).toMatchObject({ veil: 1, detail: 0 });
  });

  it("첫 화면을 지나기 직전에는 제자리와 거의 같고 이름표가 다 보인다", () => {
    const box = screenBox(at(DISTANCE - 1));
    expect(box.left).toBeCloseTo(12, 0);
    expect(box.top).toBeCloseTo(LANDED_Y, 0);
    expect(box.right).toBeCloseTo(1_412, 0);
    expect(box.bottom).toBeCloseTo(LANDED_Y + 522, 0);
    expect(riverArrivalAt(at(DISTANCE - 1), false)!.detail).toBeGreaterThan(0.99);
  });

  it("배율 때문에 스크롤이 1px 안쪽으로 모자라게 멈춰도 도착한 것으로 본다", () => {
    expect(riverArrivalAt(at(DISTANCE - 0.6), false)).toBeNull();
  });

  it("첫 화면을 지나면 변환하지 않는다", () => {
    expect(riverArrivalAt(at(DISTANCE), false)).toBeNull();
    expect(riverArrivalAt(at(DISTANCE + 500), false)).toBeNull();
  });

  it("동작 줄이기에서는 가운데 모양 없이 처음 모양과 제자리만 쓴다", () => {
    expect(riverArrivalAt(at(DISTANCE * 0.4), true)).toMatchObject({ veil: 1, detail: 0 });
    expect(riverArrivalAt(at(DISTANCE * 0.6), true)).toBeNull();
  });
});

describe("첫 화면 근처에서 스크롤이 멈춘 자리", () => {
  const rest = (from: number, to: number) => leadRestAfter({ from, to, distance: DISTANCE, headroom: LANDED_Y });

  it("내려오다 절반을 넘겼거나 제목이 잘릴 만큼만 지나치면 시장 화면 시작에 맞춘다", () => {
    expect(rest(0, 500)).toBe(DISTANCE);
    expect(rest(0, DISTANCE + 60)).toBe(DISTANCE);
  });

  it("절반을 못 넘겼거나 제목을 다 지나갔으면 그대로 둔다", () => {
    expect(rest(0, 200)).toBeNull();
    expect(rest(0, DISTANCE + LANDED_Y)).toBeNull();
    expect(rest(0, DISTANCE)).toBeNull();
  });

  it("시장 화면에서 시작한 스크롤은 되돌리지 않는다", () => {
    expect(rest(DISTANCE, DISTANCE + 60)).toBeNull();
    expect(rest(DISTANCE + 200, DISTANCE + 60)).toBeNull();
  });

  it("올라가다 절반을 넘기면 맨 위에 맞춘다", () => {
    expect(rest(DISTANCE, 300)).toBe(0);
    expect(rest(DISTANCE, 600)).toBeNull();
  });
});
