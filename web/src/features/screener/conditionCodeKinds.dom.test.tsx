// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { installDomShims } from "../../test/domSetup";
import { pickCondition, searchConditionChoices } from "../screen-dialog/conditionPick";
import { draftOf, type ScreenDraft } from "../screen-dialog/screenForm";
import { SHOWS_CODE } from "./conditionCodeKinds";
import { SentenceConditions } from "./SentenceFields";
import type { LineCode } from "./useConditionCode";

installDomShims();
afterEach(cleanup);

const noop = () => {};
const code: LineCode = { openedLine: null, pending: false, copiedLine: null, open: noop, openBlank: noop, openBase: noop, create: noop, settled: noop, resume: null };

const oneLine = (choice: ReturnType<typeof searchConditionChoices>[number]): ScreenDraft => {
  const picked = pickCondition({ ...draftOf(null), markets: ["kospi"] }, { add: "D" }, choice.pick);
  if (!picked.ok) throw new Error(choice.label);
  return picked.draft;
};

const show = (draft: ScreenDraft) => render(<QueryClientProvider client={new QueryClient()}><SentenceConditions draft={draft} locked={false} code={code} onChange={noop} /></QueryClientProvider>);

const viewButton = () => screen.queryByRole("button", { name: "조건 1 코드 보기" });

it("기본 조건 종류마다 표대로 코드 보기 단추를 둔다", () => {
  const seen = new Set<string>();
  for (const choice of searchConditionChoices("")) {
    const draft = oneLine(choice);
    const { kind } = draft.conditions[0]!;
    show(draft);
    expect([kind, viewButton() !== null]).toEqual([kind, SHOWS_CODE[kind]]);
    seen.add(kind);
    cleanup();
  }
  expect([...seen].sort()).toEqual(Object.keys(SHOWS_CODE).filter((kind) => kind !== "custom_indicator").sort());
});

it("줄의 값이 틀려 있으면 코드 보기를 끈다", () => {
  const draft = oneLine(searchConditionChoices("거래 급증")[0]!);
  show({ ...draft, conditions: draft.conditions.map((line) => (line.kind === "surge" ? { ...line, times: "" } : line)) });
  expect((viewButton() as HTMLButtonElement).disabled).toBe(true);
});
