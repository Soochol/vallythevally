import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { DEFAULT_SOURCE } from "./defaultSource";
import { EDIT_EXAMPLES, EXAMPLES, interpret } from "./offline";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

it("예시 문장과 고치기 문장이 만든 코드는 모두 컴파일 검사를 통과한다", () => {
  for (const example of EXAMPLES) {
    const made = interpret(example, DEFAULT_SOURCE, "new");
    const analysis = script.analyze(made.source);
    expect(analysis.ok, `${example}\n${made.source}\n${JSON.stringify(analysis.diagnostics)}`).toBe(true);
  }
  for (const example of EDIT_EXAMPLES) {
    const edited = interpret(example, DEFAULT_SOURCE, "edit");
    expect(edited.ok, example).toBe(true);
    const analysis = script.analyze(edited.source);
    expect(analysis.ok, `${example}\n${edited.source}\n${JSON.stringify(analysis.diagnostics)}`).toBe(true);
  }
  expect(script.analyze(DEFAULT_SOURCE).ok).toBe(true);
});
