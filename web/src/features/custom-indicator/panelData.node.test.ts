import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { KIND_ORDER } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { LibraryEntry } from "../../stores/customIndicators";
import initScript from "../../wasm/script/script.js";
import { argHelpAt } from "./argHelp";
import { BUILTIN_ABOUT } from "./builtinAbout";
import { loadItems, type LoadChart } from "./loadItems";
import { openFresh, openOriginal, transition } from "./panelState";
import { saveText, saveView, type SaveFacts } from "./saveStatus";

beforeAll(async () => {
  await initScript({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const ma = (id: string, period: number): IndicatorConfig => ({ id, spec: { kind: "ma", method: "sma", period }, panel: "price", visible: true, style: { colors: [], width: 1 } });
const entry = (id: string, name: string, rest: Partial<LibraryEntry> = {}): LibraryEntry => ({ id, name, source: "plot(close, \"값\")", look: { place: null, plots: [] }, revision: 1, definition: null, ...rest });
const chart: LoadChart = { period: "D", indicators: [ma("m5", 5)] };

describe("불러오기 목록", () => {
  const entries = [entry("a", "눌림 확인", { description: "고점에서 얼마나 내려왔는지", updatedAt: 1_000 }), entry("b", "거래 붐빔", { updatedAt: Date.UTC(2026, 11, 19) / 1000 })];

  it("내 지표는 최근에 고친 것부터, 기본 지표는 설명과 차트에 있는지를 함께 보인다", () => {
    const { mine, builtin } = loadItems(entries, chart, "");
    expect(mine.map((item) => [item.name, item.when, item.onChart])).toEqual([["거래 붐빔", "12월 19일", false], ["눌림 확인", "1월 1일", false]]);
    expect(builtin[0]).toMatchObject({ name: "이동평균", description: BUILTIN_ABOUT.ma, onChart: true, configId: "m5", refused: null });
    expect(builtin.every((item) => item.description !== "")).toBe(true);
    expect(builtin.map((item) => item.kind)).not.toContain("volumeProfile");
  });

  it("계정에 저장된 지표와 아직 저장 전인 지표가 섞여도 최근에 바꾼 순서로 선다", () => {
    const at = (day: number) => Date.UTC(2026, 11, day, 3);
    const mixed = [
      entry("old", "어제 올린 것", { revision: at(21), updatedAt: at(21) / 1000 }),
      entry("new", "처음 저장 전", { revision: at(23), unsaved: "saving" }),
      entry("edited", "고치고 저장 전", { revision: at(24), updatedAt: at(19) / 1000, unsaved: "failed" }),
      entry("local", "못 옮긴 것", { revision: at(20) }),
      entry("latest", "방금 올린 것", { revision: at(22), updatedAt: at(22) / 1000 }),
    ];
    expect(loadItems(mixed, chart, "").mine.map((item) => [item.name, item.when])).toEqual([
      ["고치고 저장 전", "12월 24일"],
      ["처음 저장 전", "12월 23일"],
      ["방금 올린 것", "12월 22일"],
      ["어제 올린 것", "12월 21일"],
      ["못 옮긴 것", "12월 20일"],
    ]);
  });

  it.each([["고점", ["눌림 확인"], []], ["ㄴㄹ", ["눌림 확인"], []], ["이동 평균", [], ["이동평균"]]] as const)("%s 로 이름과 설명에서 찾는다", (query, mine, builtin) => {
    const found = loadItems(entries, chart, query);
    expect(found.mine.map((item) => item.name)).toEqual(mine);
    expect(found.builtin.map((item) => item.name)).toEqual(expect.arrayContaining([...builtin]));
  });

  it("모든 기본 지표 종류에 설명 한 문장이 있다", () => {
    expect(KIND_ORDER.filter((kind) => !BUILTIN_ABOUT[kind as keyof typeof BUILTIN_ABOUT])).toEqual([]);
  });
});

describe("함수의 인자 자리", () => {
  const active = (source: string, offset: number) => argHelpAt(source, offset)?.slots.map((slot) => slot.active);

  it("커서가 든 안쪽 함수의 자리를 가리킨다", () => {
    const source = "plot(sma(close, 20), \"평균\")";
    expect(argHelpAt(source, 10)?.ko).toBe("단순 이동평균");
    expect(active(source, 10)).toEqual([true, false]);
    expect(active(source, 17)).toEqual([false, true]);
  });

  it("아직 닫지 않은 함수에서도 다음 자리를 가리킨다", () => {
    expect(active("sma(close, ", 11)).toEqual([false, true]);
  });

  it("인수를 몇 개든 받는 함수는 셋째부터 마지막 자리를 가리킨다", () => {
    const source = "plot(max(open, close, high), \"큰 값\")";
    expect(active(source, source.indexOf("high"))).toEqual([false, true]);
  });

  it("묶음으로 받는 함수도 자리를 알려 준다", () => {
    const source = "위, 가운데, 아래 = bb(close, 20, 2)";
    expect(argHelpAt(source, source.indexOf("20"))?.ko).toBe("볼린저 밴드 세 선");
    expect(active(source, source.indexOf("20"))).toEqual([false, true, false]);
  });

  it("사용자가 같은 이름을 쓰면 내장 함수 대신 바깥 함수의 자리를 알려 준다", () => {
    const source = "def bb(a, n):\n    return a\nplot(bb(close, 20), \"내 밴드\")";
    expect(argHelpAt(source, source.lastIndexOf("20"))?.ko).toBe("차트에 그리기");
  });

  it("함수 괄호 밖이거나 함수가 없으면 비운다", () => {
    expect(argHelpAt("a = sma(close, 5)", 0)).toBeNull();
    expect(argHelpAt("a = close", 3)).toBeNull();
  });
});

describe("저장 상태", () => {
  const written = transition(openFresh({ id: "a", name: "새 지표", look: { place: null, plots: [] } }), { type: "edit", change: { type: "source", source: "b", labels: ["1"] }, before: { type: "source", source: "", labels: [] }, at: 0 }).state;
  const facts = (rest: Partial<SaveFacts> = {}): SaveFacts => ({ panel: written, save: "saved", unsaved: undefined, updatedAt: Date.UTC(2026, 11, 26, 5, 32) / 1000, visitor: false, ...rest });
  const text = (rest: Partial<SaveFacts> = {}) => saveText(saveView(facts(rest)));

  it("계정에 저장한 시각, 저장하는 중, 실패, 로그인 전을 나눠 보인다", () => {
    expect(text()).toBe("계정에 저장됨 · 14:32");
    expect(text({ save: "saving" })).toBe("저장하는 중");
    expect(text({ unsaved: "saving" })).toBe("저장하는 중");
    expect(text({ save: "failed" })).toBe("저장하지 못했습니다");
    expect(text({ unsaved: "failed" })).toBe("저장하지 못했습니다");
    expect(text({ visitor: true })).toBe("이 브라우저에만 있음");
  });

  it("틀린 코드는 마지막으로 맞은 코드가 남았다고 알리고 저장됨으로 보이지 않는다", () => {
    expect(text({ panel: { ...written, source: "b(" } })).toBe("아직 저장되지 않았습니다 · 마지막으로 맞은 코드가 남아 있습니다");
  });

  it("아무것도 적지 않은 새 지표와 고치지 않은 기본 지표는 저장됨이 아니다", () => {
    expect(saveView(facts({ panel: openFresh({ id: "a", name: "새 지표", look: { place: null, plots: [] } }) })).kind).toBe("unwritten");
    expect(saveView(facts({ panel: openOriginal({ id: "a", name: "내 것", compiled: { source: "a", labels: [] }, look: { place: null, plots: [] } }) })).kind).toBe("original");
  });
});
