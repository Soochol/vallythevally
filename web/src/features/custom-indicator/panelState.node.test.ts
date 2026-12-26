import { describe, expect, it } from "vitest";
import { canUndo, openFresh, openMine, openOriginal, transition, type Change, type PanelEffect, type PanelEvent, type PanelState } from "./panelState";

const look = { place: null, plots: [] };
const doc = { id: "one", name: "이동평균 2", compiled: { source: "a", labels: ["5"] }, look };
const write = (source: string, labels: string[] | null): Change => ({ type: "source", source, labels });
const event = (change: Change, before: Change, at = 0): PanelEvent => ({ type: "edit", change, before, at });
const types = (effects: readonly PanelEffect[]) => effects.map((effect) => effect.type);

function play(state: PanelState, ...events: PanelEvent[]) {
  const effects: PanelEffect[] = [];
  for (const next of events) {
    const turn = transition(state, next);
    state = turn.state;
    effects.push(...turn.effects);
  }
  return { state, effects };
}

describe("기본 지표의 코드를 연 판", () => {
  it("고치지 않고 닫으면 아무것도 저장하거나 바꾸지 않는다", () => {
    expect(play(openOriginal(doc), { type: "close" }).effects).toEqual([]);
  });

  it("틀린 코드만 적는 동안에는 복사본을 만들지 않는다", () => {
    const { state, effects } = play(openOriginal(doc), event(write("a(", null), write("a", ["5"])));
    expect(effects).toEqual([]);
    expect(state).toMatchObject({ stage: "original", source: "a(" });
    expect(canUndo(state)).toBe(false);
  });

  it("처음 맞는 코드로 고치면 복사본을 저장하고 그 자리에 바꿔 넣는다", () => {
    const { state, effects } = play(openOriginal(doc), event(write("b", ["6"]), write("a", ["5"])));
    expect(state.stage).toBe("copy");
    expect(types(effects)).toEqual(["save", "copy"]);
    expect(effects[0]).toMatchObject({ id: "one", name: "이동평균 2", source: "b" });
  });

  it("차트 설정으로 옮길 수 없는 모양 변경은 복사본이 된다", () => {
    const { effects } = play(openOriginal(doc), event({ type: "look", label: "5", patch: { color: "red" } }, { type: "look", label: "5", patch: { color: null } }));
    expect(types(effects)).toEqual(["save", "copy"]);
    expect(effects[0]).toMatchObject({ look: { plots: [{ label: "5", color: "red" }] } });
  });

  it("되돌리기 한 번이면 원래 지표로 돌아가고 복사본을 버린다", () => {
    const { state, effects } = play(openOriginal(doc), event(write("b", ["6"]), write("a", ["5"])), { type: "undo" });
    expect(state).toMatchObject({ stage: "original", source: "a" });
    expect(types(effects).slice(2)).toEqual(["uncopy", "draft", "discard"]);
    expect(canUndo(state)).toBe(false);
  });
});

describe("기본 지표의 숫자와 색을 차트 설정으로 바꾼 판", () => {
  const before = { profile: "D" as const, indicators: [], panels: [] };

  it("복사본 없이 되돌리기가 생기고, 되돌리면 바꾸기 전 설정을 돌려 놓는다", () => {
    const { state, effects } = play(openOriginal(doc), { type: "tuned", slot: "number:0", before, at: 0 }, { type: "tuned", slot: "number:0", before: { ...before, profile: "minute" }, at: 300 });
    expect([state.stage, state.history.length, effects.length]).toEqual(["original", 1, 0]);
    expect(play(state, { type: "undo" }).effects).toEqual([{ type: "retune", arranged: before }]);
  });

  it("차트가 다시 만든 코드를 따라가되 적던 틀린 코드는 남긴다", () => {
    const mirror: PanelEvent = { type: "mirror", compiled: { source: "b", labels: ["7"] }, look };
    expect(play(openOriginal(doc), mirror).state).toMatchObject({ source: "b", origin: "b", compiled: { source: "b" } });
    expect(play(openOriginal(doc), event(write("a(", null), write("a", ["5"])), mirror).state).toMatchObject({ source: "a(", compiled: { source: "b" } });
  });

  it("복사본 만들기 단추는 코드를 고치지 않고도 복사본을 저장한다", () => {
    const { state, effects } = play(openOriginal(doc), { type: "copy", at: 0 });
    expect(state.stage).toBe("copy");
    expect(types(effects)).toEqual(["save", "copy"]);
    expect(effects[0]).toMatchObject({ source: "a", originSource: "a" });
  });

  it("복사본에는 복사했을 때의 코드를 함께 저장한다", () => {
    const { effects } = play(openOriginal({ ...doc, description: "평균선" }), event(write("b", ["6"]), write("a", ["5"])));
    expect(effects[0]).toMatchObject({ source: "b", originSource: "a", description: "평균선" });
  });
});

describe("새 지표를 만든 판", () => {
  const fresh = openFresh({ id: "new", name: "새 지표", look });

  it("아무것도 적지 않고 닫으면 저장하지 않고 만든 것을 지운다", () => {
    expect(types(play(fresh, { type: "close" }).effects)).toEqual([]);
  });

  it("이름을 자동 이름 그대로 다시 적는 것은 저장이 아니다", () => {
    const { state, effects } = play(fresh, event({ type: "name", name: "새 지표" }, { type: "name", name: "새 지표" }));
    expect([state.stage, effects]).toEqual(["fresh", []]);
  });

  it("설명만 적어도 저장한다", () => {
    const { state, effects } = play(fresh, event({ type: "description", description: "메모" }, { type: "description", description: "" }));
    expect(state.stage).toBe("mine");
    expect(types(effects)).toEqual(["save"]);
    expect(effects[0]).not.toHaveProperty("originSource");
  });

  it("적었다가 모두 지우고 닫으면 문서와 선을 지운다", () => {
    const { effects } = play(fresh, event(write("b", ["6"]), write("", [])), event(write("", []), write("b", ["6"]), 5000), { type: "close" });
    expect(types(effects).slice(-2)).toEqual(["dropLine", "discard"]);
  });
});

describe("내 지표를 고치는 판", () => {
  it("틀린 코드는 저장하지 않고 초안으로만 둔다", () => {
    const { state, effects } = play(openMine(doc, null), event(write("a(", null), write("a", ["5"])));
    expect(effects).toEqual([{ type: "draft", id: "one", source: "a(" }]);
    expect(state.compiled.source).toBe("a");
  });

  it("초안이 있으면 초안을 보이고 차트는 저장한 코드를 쓴다", () => {
    expect(openMine(doc, "a(")).toMatchObject({ source: "a(", compiled: { source: "a" } });
  });

  it("코드에서 사라진 선의 모양은 저장하지 않는다", () => {
    const held = { ...doc, look: { place: null, plots: [{ label: "5", color: "red", width: null, view: null }] } };
    const { effects } = play(openMine(held, null), event(write("b", ["6"]), write("a", ["5"])));
    expect(effects[0]).toMatchObject({ type: "save", look: { plots: [] } });
  });

  it("숫자 조절은 문서를 저장하지 않고 차트 설정만 바꾼다", () => {
    const { effects } = play(openMine(doc, null), event({ type: "param", key: "n", value: 9 }, { type: "param", key: "n", value: null }));
    expect(types(effects)).toEqual(["chart"]);
  });

  it("이어서 친 글자는 되돌리기 한 번으로 묶는다", () => {
    const { state } = play(openMine(doc, null), event(write("ab", ["5"]), write("a", ["5"]), 0), event(write("abc", ["5"]), write("ab", ["5"]), 500), { type: "undo" });
    expect(state.source).toBe("a");
    expect(canUndo(state)).toBe(false);
  });

  it("사이를 두고 고친 것은 따로 되돌린다", () => {
    const { state } = play(openMine(doc, null), event(write("ab", ["5"]), write("a", ["5"]), 0), event(write("abc", ["5"]), write("ab", ["5"]), 2000), { type: "undo" });
    expect(state.source).toBe("ab");
    expect(canUndo(state)).toBe(true);
  });
});
