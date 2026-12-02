import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { GROUP_LABEL, TEMPLATES } from "./templates";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

test("템플릿 열두 개는 여섯 갈래에 둘씩이고 모두 오류 없이 읽힌다", () => {
  expect(TEMPLATES).toHaveLength(12);
  for (const group of Object.keys(GROUP_LABEL)) expect(TEMPLATES.filter((t) => t.group === group)).toHaveLength(2);
  expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(12);
  for (const template of TEMPLATES) {
    const analysis = script.analyze(template.source);
    expect(analysis.ok ? [] : analysis.diagnostics.map((d) => `${template.id} ${d.line}:${d.col} ${d.message}`)).toEqual([]);
    for (const name of template.functions) expect(template.source, `${template.id} ${name}`).toContain(name === "market_cap" ? name : `${name}(`);
  }
});
