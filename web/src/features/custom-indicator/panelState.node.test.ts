import { describe, expect, it } from "vitest";
import { canUndo, openFresh, openMine, openOriginal, transition, type Change, type PanelEffect, type PanelEvent, type PanelState } from "./panelState";

const look = { place: null, plots: [] };
const doc = { id: "one", name: "내 이동평균", compiled: { source: "a", labels: ["5"] }, look };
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
    expect(effects[0]).toMatchObject({ id: "one", name: "내 이동평균", source: "b" });
  });

  it("색만 바꿔도 복사본을 만든다", () => {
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

describe("새 지표를 만든 판", () => {
  it("고치기 전에는 저장하지 않고, 고치지 않고 닫으면 차트의 선과 문서를 지운다", () => {
    const fresh = openFresh(doc);
    expect(types(fresh.effects)).toEqual(["hold"]);
    expect(types(play(fresh.state, { type: "close" }).effects)).toEqual(["dropLine", "discard"]);
  });

  it("한 번 고치면 선을 남기고 닫아도 지우지 않는다", () => {
    const { effects } = play(openFresh(doc).state, event(write("b", ["6"]), write("a", ["5"])), { type: "close" });
    expect(types(effects)).toEqual(["keepLine", "save", "draft", "follow"]);
  });

  it("로그인하러 가면 고치지 않았어도 남긴다", () => {
    const { state, effects } = play(openFresh(doc).state, { type: "login" }, { type: "close" });
    expect(state.stage).toBe("mine");
    expect(types(effects)).toEqual(["keepLine", "save"]);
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
