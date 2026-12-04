import { expect, test } from "vitest";
import { COACH_STEPS, currentCoachStep, IDLE_COACH_STATE, reduceCoachTour, startCoachTour } from "./tour";

test("next·prev·skip으로 단계를 오가고 끝내면 auto 기원에서는 persist_done을 낸다", () => {
  let state = startCoachTour("auto");
  expect(currentCoachStep(state)?.id).toBe("search");

  const stay = reduceCoachTour(state, { type: "prev" });
  expect(stay.state).toEqual(state);
  expect(stay.effects).toEqual([]);

  const step2 = reduceCoachTour(state, { type: "next" });
  expect(currentCoachStep(step2.state)?.id).toBe("replay");

  const back = reduceCoachTour(step2.state, { type: "prev" });
  expect(currentCoachStep(back.state)?.id).toBe("search");

  const skipped = reduceCoachTour(step2.state, { type: "skip" });
  expect(skipped.state).toEqual(IDLE_COACH_STATE);
  expect(skipped.effects).toEqual([{ kind: "persist_done" }]);

  state = startCoachTour("auto");
  for (let i = 0; i < COACH_STEPS.length - 1; i++) {
    const moved = reduceCoachTour(state, { type: "next" });
    expect(moved.effects).toEqual([]);
    state = moved.state;
  }
  expect(currentCoachStep(state)?.id).toBe("settings");

  const completed = reduceCoachTour(state, { type: "next" });
  expect(completed.state).toEqual(IDLE_COACH_STATE);
  expect(completed.effects).toEqual([{ kind: "persist_done" }]);
});

test("레이아웃 단계는 메뉴가 열려도 단계를 유지하고 틀을 만들면 관심종목 단계로 넘어간다", () => {
  const layoutIndex = COACH_STEPS.findIndex((step) => step.id === "layout");
  const atLayout = { kind: "active" as const, index: layoutIndex, menuOpen: false, origin: "auto" as const };

  const opened = reduceCoachTour(atLayout, { type: "target_clicked" });
  expect(opened.state).toEqual({ kind: "active", index: layoutIndex, menuOpen: true, origin: "auto" });
  expect(opened.effects).toEqual([]);

  const created = reduceCoachTour(opened.state, { type: "preset_created" });
  expect(currentCoachStep(created.state)?.id).toBe("watchlist");
  expect(created.state.kind === "active" && created.state.menuOpen).toBe(false);
  expect(created.effects).toEqual([]);
});

test("마지막 시스템 설정 단계에서 대상을 누르면 끝나면서 open_kiwoom을 내고 replay 기원은 기록을 바꾸지 않는다", () => {
  const lastIndex = COACH_STEPS.length - 1;
  const autoLast = { kind: "active" as const, index: lastIndex, menuOpen: false, origin: "auto" as const };
  const autoClicked = reduceCoachTour(autoLast, { type: "target_clicked" });
  expect(autoClicked.state).toEqual(IDLE_COACH_STATE);
  expect(autoClicked.effects).toEqual([{ kind: "persist_done" }, { kind: "open_kiwoom" }]);

  const replayLast = { kind: "active" as const, index: lastIndex, menuOpen: false, origin: "replay" as const };
  const replayClicked = reduceCoachTour(replayLast, { type: "target_clicked" });
  expect(replayClicked.state).toEqual(IDLE_COACH_STATE);
  expect(replayClicked.effects).toEqual([{ kind: "open_kiwoom" }]);

  const replaySkipped = reduceCoachTour(startCoachTour("replay"), { type: "skip" });
  expect(replaySkipped.state).toEqual(IDLE_COACH_STATE);
  expect(replaySkipped.effects).toEqual([]);

  const silent = reduceCoachTour(startCoachTour("auto"), { type: "dismiss_silent" });
  expect(silent.state).toEqual(IDLE_COACH_STATE);
  expect(silent.effects).toEqual([]);
});
