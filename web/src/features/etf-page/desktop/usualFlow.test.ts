import { expect, test } from "vitest";
import type { FlowFund } from "./moneyRiver";
import { streakText, timesText, usualFlows } from "./usualFlow";

const fund = (code: string, theme: string, dailyWon: readonly number[]): FlowFund => ({ code, name: code, theme, domestic: true, dailyWon, holdings: [] });
const steady = (won: number, days: number): number[] => Array<number>(days).fill(won);

test("평소는 지금보다 앞선 같은 길이 기간들의 가운데 값이다", () => {
  const usual = usualFlows([fund("a", "반도체", [...steady(10, 30), 40, 60])], { from: 30, to: 31 });
  expect(usual.get("in:1:반도체")).toEqual({ won: 20, times: 5, streakDays: 32 });
});

test("한 묶음의 ETF를 방향마다 더하고 평소는 더 크게 움직인 쪽으로 셈한다", () => {
  const usual = usualFlows([fund("a", "반도체", steady(10, 31)), fund("b", "반도체", steady(5, 31)), fund("c", "반도체", [...steady(-2, 30), -8])], { from: 30, to: 30 });
  expect(usual.get("in:1:반도체")).toMatchObject({ won: 15, times: 1 });
  expect(usual.get("out:1:반도체")).toMatchObject({ won: 15, times: 8 / 15, streakDays: 0 });
  expect(usual.get("in:2:b")).toMatchObject({ won: 5, times: 1 });
});

test("앞서 돈이 나가기만 했어도 움직인 크기와 견준다", () => {
  expect(usualFlows([fund("a", "반도체", [...steady(-10, 20), 30])], { from: 20, to: 20 }).get("in:2:a")).toEqual({ won: 10, times: 3, streakDays: 1 });
});

test("앞선 기간이 모자라면 평소를 말하지 않는다", () => {
  expect(usualFlows([fund("a", "반도체", steady(10, 15))], { from: 14, to: 14 }).size).toBe(0);
  expect(usualFlows([fund("a", "반도체", steady(10, 16))], { from: 15, to: 15 }).size).toBe(2);
});

test("평소 돈이 없던 곳은 가장 큰 배수로 적는다", () => {
  const usual = usualFlows([fund("a", "로봇과 AI", [...steady(0, 20), 7])], { from: 20, to: 20 });
  expect(timesText(usual.get("in:1:로봇과 AI")!.times)).toBe("10배 이상");
});

test("이어진 날은 사흘부터 말한다", () => {
  expect(streakText({ won: 1, times: 1, streakDays: 2 }, "in")).toBeNull();
  expect(streakText({ won: 1, times: 1, streakDays: 4 }, "out")).toBe("4일째 나가는 중");
});
