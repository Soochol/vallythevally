import { expect, test } from "vitest";
import { createHolds, createOrderLanes } from "./orderLanes";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

test("서로 다른 주문의 쓰기는 앞 쓰기가 끝나기를 기다리지 않고, 같은 주문의 쓰기만 차례를 지킨다", async () => {
  const lanes = createOrderLanes();
  const started: string[] = [];
  const first = gate();
  const run = (name: string, keys: string[], until: Promise<void> = Promise.resolve()) =>
    lanes.run(keys, () => {
      started.push(name);
      return until;
    });
  run("정정 1", ["1"], first.promise);
  run("새 주문", []);
  run("새 주문 2", []);
  run("취소 2", ["2"]);
  run("취소 1", ["1"]);
  run("묶음 1·3", ["1", "3"]);
  run("취소 3", ["3"]);
  await settle();
  expect(started).toEqual(["정정 1", "새 주문", "새 주문 2", "취소 2"]);

  first.open();
  await settle();
  expect(started.slice(4)).toEqual(["취소 1", "묶음 1·3", "취소 3"]);
});

test("앞 쓰기가 실패해도 같은 주문의 다음 쓰기는 이어 간다", async () => {
  const lanes = createOrderLanes();
  const started: string[] = [];
  lanes.run(["1"], () => Promise.reject(new Error("끊김")));
  lanes.run(["1"], async () => {
    started.push("다음");
  });
  await settle();
  expect(started).toEqual(["다음"]);
});

test("잡은 쪽이 모두 놓아야 풀리고 한 번 놓은 것을 다시 놓아도 남의 몫은 풀지 않는다", () => {
  const holds = createHolds();
  const first = holds.hold("1");
  const second = holds.hold("1");
  first();
  first();
  expect(holds.held("1")).toBe(true);
  second();
  expect(holds.held("1")).toBe(false);
});
