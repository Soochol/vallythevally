import { describe, expect, test } from "vitest";
import type { Condition } from "../../api/generated/Condition";
import type { Screen } from "../../api/generated/Screen";
import { summarizeConditionsLine } from "../screener/phoneScreenerModel";
import { clausesOf, type DropSpot } from "./clauses";
import { pickCondition } from "./conditionPick";
import {
  addCondition,
  checkDraft,
  draftOf,
  duplicateCondition,
  MAX_CONDITIONS,
  moveCondition,
  placeCondition,
  removeCondition,
  type ScreenDraft,
  setJoin,
} from "./screenForm";

const nameOf = (key: number) => "ABCDEFGHIJ"[key]!;
const keyOf = (name: string) => "ABCDEFGHIJ".indexOf(name);
const condition = (n: number): Condition => ({ kind: "new_high", period: "D", recentBars: 1, field: "high", n });
const screenOf = (count: number, orWithPrevious?: number[]): Screen => ({
  id: "s",
  name: "묶음",
  markets: [],
  exclude: [],
  conditions: Array.from({ length: count }, (_, i) => condition(20 + i)),
  ...(orWithPrevious ? { orWithPrevious } : {}),
});

const written = (draft: ScreenDraft) => clausesOf(draft).map((clause) => clause.map((line) => nameOf(line.key)).join("|")).join(" & ");

function draftFrom(shape: string): ScreenDraft {
  const clauses = shape.split(" & ").map((clause) => clause.split("|"));
  const draft = draftOf(screenOf(clauses.flat().length));
  const lines = clauses.flat().map((name, i) => ({ ...draft.conditions[i]!, key: keyOf(name) }));
  const joined = clauses.flatMap((clause) => clause.slice(1).map(keyOf));
  return { ...draft, conditions: lines, ...(joined.length > 0 ? { joined } : {}) };
}

const savedOf = (draft: ScreenDraft): Screen => {
  const checked = checkDraft(draft, "s", []);
  if (!checked.ok) throw new Error("검사를 통과해야 한다");
  return checked.screen;
};

describe("또는 묶음", () => {
  test("새로 넣은 조건은 혼자 끝에 붙는다", () => {
    const next = addCondition(draftFrom("A|B"));
    expect(written(next)).toBe("A|B & C");
  });

  test.each([
    ["A|B & C", "A", "B & C"],
    ["A & B|C", "B", "A & C"],
    ["A|B|C", "B", "A|C"],
    ["A|B", "B", "A"],
  ])("%s에서 %s를 지우면 %s", (before, name, after) => {
    const next = removeCondition(draftFrom(before), keyOf(name));
    expect(written(next)).toBe(after);
    expect("joined" in next).toBe(after.includes("|"));
  });

  test.each([
    ["A|B & C", "A", "A|D|B & C"],
    ["A|B & C", "B", "A|B|D & C"],
    ["A & B & C", "B", "A & B & D & C"],
  ])("%s에서 %s를 복제하면 %s", (before, name, after) => {
    expect(written(duplicateCondition(draftFrom(before), keyOf(name)))).toBe(after);
  });

  test("조건이 가득 차면 복제하지 않는다", () => {
    const full = draftOf(screenOf(MAX_CONDITIONS, [1]));
    expect(duplicateCondition(full, 0)).toBe(full);
  });

  test.each([
    ["A|B|C & D", "B", -1, "B|A|C & D"],
    ["A|B|C & D", "B", 1, "A|C|B & D"],
    ["A|B|C & D", "C", 1, "A|B & C & D"],
    ["A & B|C", "B", -1, "A & B & C"],
    ["A & B|C", "A", 1, "B|C & A"],
    ["A|B & C", "C", -1, "C & A|B"],
    ["A|B & C|D", "A", 1, "B|A & C|D"],
    ["A|B", "A", -1, "A|B"],
  ] as const)("%s에서 %s를 %i칸 옮기면 %s", (before, name, by, after) => {
    expect(written(moveCondition(draftFrom(before), keyOf(name), by))).toBe(after);
  });

  const line = (name: string): DropSpot => ({ kind: "line", key: keyOf(name) });
  const between = (above: string, below: string): DropSpot => ({ kind: "between", above: keyOf(above), below: keyOf(below) });

  test.each([
    ["A|B & C", "C", "묶음의 줄", line("A"), "C|A|B"],
    ["A|B & C", "C", "묶음의 아래 줄", line("B"), "A|C|B"],
    ["A|B & C", "C", "또는 자리", between("A", "B"), "A|C|B"],
    ["A|B & C", "A", "혼자 있는 줄", line("C"), "B & C & A"],
    ["A|B & C & D", "D", "그리고 자리", between("B", "C"), "A|B & D & C"],
    ["A|B & C", "B", "그리고 자리", between("B", "C"), "A & B & C"],
    ["A|B", "A", "맨 위", { kind: "top" }, "A & B"],
    ["A|B", "B", "맨 위", { kind: "top" }, "B & A"],
    ["A|B", "A", "맨 아래", { kind: "bottom" }, "B & A"],
    ["A|B", "B", "맨 아래", { kind: "bottom" }, "A & B"],
    ["A|B|C", "A", "같은 묶음의 끝 줄", line("C"), "B|C|A"],
    ["A|B|C", "B", "자기 바로 위 또는 자리", between("A", "B"), "A|B|C"],
    ["A & B", "B", "혼자 있는 위 줄", line("A"), "B & A"],
    ["A & B|C", "B", "자기 바로 위 그리고 자리", between("A", "B"), "A & B & C"],
  ] as const)("%s에서 %s를 %s에 놓으면", (before, name, _where, spot, after) => {
    expect(written(placeCondition(draftFrom(before), keyOf(name), spot))).toBe(after);
  });

  test("이웃 사이를 또는으로 이으면 두 묶음이 합쳐지고 그리고로 바꾸면 그 자리에서 갈라진다", () => {
    const start = draftFrom("A|B & C|D");
    const merged = setJoin(start, keyOf("C"), "or");
    expect(written(merged)).toBe("A|B|C|D");
    expect(written(setJoin(merged, keyOf("B"), "and"))).toBe("A & B|C|D");
    expect(written(setJoin(start, keyOf("A"), "or"))).toBe("A|B & C|D");
  });

  test("묶음 안 조건을 두 줄 바로가기로 바꾸면 두 줄은 묶음 바로 아래에 그리고로 놓인다", () => {
    const picked = pickCondition(draftFrom("A|B|C & D"), { replace: keyOf("B") }, { shortcut: "shaved_bull" });
    if (!picked.ok) throw new Error("넣어야 한다");
    expect(clausesOf(picked.draft).map((clause) => clause.map((l) => l.key))).toEqual([[0, 2], [1], [5], [3]]);
  });

  test("묶음 안 조건을 한 줄 바로가기로 바꾸면 묶음에 남는다", () => {
    const picked = pickCondition(draftFrom("A|B & C"), { replace: keyOf("B") }, { shortcut: "bull" });
    if (!picked.ok) throw new Error("넣어야 한다");
    expect(written(picked.draft)).toBe("A|B & C");
  });

  test("혼자 있는 조건을 두 줄 바로가기로 바꾸거나 더하면 둘 다 그리고다", () => {
    const replaced = pickCondition(draftFrom("A & B"), { replace: keyOf("A") }, { shortcut: "gap_up_bear" });
    const added = pickCondition(draftFrom("A|B"), { add: "D" }, { shortcut: "gap_up_bear" });
    if (!replaced.ok || !added.ok) throw new Error("넣어야 한다");
    expect(clausesOf(replaced.draft).map((clause) => clause.length)).toEqual([1, 1, 1]);
    expect(clausesOf(added.draft).map((clause) => clause.length)).toEqual([2, 1, 1]);
  });

  test("저장한 조건식을 열고 다시 저장하면 묶음 자리가 그대로다", () => {
    const screen = screenOf(5, [1, 2, 4]);
    expect(written(draftOf(screen))).toBe("A|B|C & D|E");
    expect(savedOf(draftOf(screen))).toEqual(screen);
  });

  test("편집해 key가 뒤섞여도 저장하는 값은 순서의 자리다", () => {
    const moved = moveCondition(draftFrom("A & B|C"), keyOf("A"), 1);
    expect(savedOf(moved).orWithPrevious).toEqual([1]);
    expect(savedOf(moved).conditions.map((c) => ("n" in c ? c.n : null))).toEqual([21, 22, 20]);
  });

  test("또는이 없는 옛 조건식은 필드 없이 같은 JSON으로 저장된다", () => {
    const old = screenOf(3);
    expect(JSON.stringify(savedOf(draftOf(old)))).toBe(JSON.stringify({ id: "s", name: "묶음", markets: [], exclude: [], conditions: old.conditions }));
    expect("joined" in draftOf(old)).toBe(false);
  });

  test("묶음을 모두 풀면 필드를 쓰지 않는다", () => {
    const split = setJoin(draftOf(screenOf(2, [1])), 1, "and");
    expect("orWithPrevious" in savedOf(split)).toBe(false);
  });

  test("휴대폰 요약은 묶음을 또는과 괄호로, 묶음 사이를 그리고로 적는다", () => {
    const said = (draft: ScreenDraft) => summarizeConditionsLine(draft);
    expect(said(draftOf(screenOf(3, [1])))).toBe("(20일 고가 돌파 또는 21일 고가 돌파) 그리고 22일 고가 돌파");
    expect(said(draftOf(screenOf(2, [1])))).toBe("20일 고가 돌파 또는 21일 고가 돌파");
    expect(said(draftOf(screenOf(2)))).toBe("20일 고가 돌파, 21일 고가 돌파");
  });
});

function randomSource(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 16) % below;
  };
}

const togetherPairs = (draft: ScreenDraft, among: readonly number[]) => {
  const clauses = clausesOf(draft).map((clause) => clause.map((line) => line.key));
  return among.flatMap((a, i) => among.slice(i + 1).map((b) => `${a},${b},${clauses.some((clause) => clause.includes(a) && clause.includes(b))}`)).sort();
};

test("어떤 옮기기·놓기·지우기·복제를 이어 해도 손대지 않은 조건끼리의 묶음 관계는 그대로다", () => {
  const seen = { move: 0, place: 0, remove: 0, duplicate: 0 };
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = randomSource(seed);
    let draft = draftOf(screenOf(5, [1, 3, 4].filter(() => random(2) === 1)));
    for (let step = 0; step < 20; step += 1) {
      if (draft.conditions.length < 2) draft = addCondition(draft);
      const keys = draft.conditions.map((line) => line.key);
      const key = keys[random(keys.length)]!;
      const other = keys[random(keys.length)]!;
      const at = random(keys.length - 1);
      const spots: DropSpot[] = [{ kind: "line", key: other }, { kind: "between", above: keys[at]!, below: keys[at + 1]! }, { kind: "top" }, { kind: "bottom" }];
      const operation = (["move", "place", "remove", "duplicate"] as const)[random(4)]!;
      const next = operation === "move" ? moveCondition(draft, key, random(2) === 0 ? -1 : 1)
        : operation === "place" ? placeCondition(draft, key, spots[random(spots.length)]!)
          : operation === "remove" ? removeCondition(draft, key)
            : duplicateCondition(draft, key);
      seen[operation] += 1;
      const untouched = keys.filter((held) => held !== key);
      expect(togetherPairs(next, untouched), `seed ${seed} step ${step} ${operation} ${written(draft)} -> ${written(next)}`).toEqual(togetherPairs(draft, untouched));
      expect(next.conditions.map((line) => line.key).filter((held) => untouched.includes(held)).sort((a, b) => a - b)).toEqual(untouched.toSorted((a, b) => a - b));
      expect(new Set(next.conditions.map((line) => line.key)).size).toBe(next.conditions.length);
      expect((next.joined ?? []).includes(next.conditions[0]?.key ?? -1)).toBe(false);
      draft = next;
    }
  }
  expect(Object.values(seen).every((count) => count > 100)).toBe(true);
});
