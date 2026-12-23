// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { RuleSentenceView } from "./RuleSentence";

afterEach(cleanup);

const source = "buy(when=close > open)\n";
const analysis = { ok: true, summary: [{ line: 1, text: "매수: 조건" }], strategy: { minute: false }, diagnostics: [] } as unknown as ScriptAnalysis;
const located = { source, params: [], strategy: null, period: null };

const show = (ok: boolean) => render(<RuleSentenceView analysis={analysis} located={located} startedFrom={null} current waiting={false} analyze={() => ({ ok }) as ScriptAnalysis} onTune={() => undefined} />);

test.each([true, false])("넣을 코드를 분석해 읽히는 때만 넣기를 누를 수 있다: %s", (ok) => {
  show(ok);
  expect((screen.getByRole("button", { name: "손절 넣기" }) as HTMLButtonElement).disabled).toBe(!ok);
});
