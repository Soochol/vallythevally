import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { GROUP_LABEL, PHASE2_TEMPLATES, TEMPLATES } from "./templates";

const SERIES_NAMES = new Set(["market_cap", "program_net", "whale_net", "vi_count"]);

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
});

test("템플릿 24종은 여덟 갈래에 셋씩이고 모두 오류 없이 읽힌다", () => {
  expect(TEMPLATES).toHaveLength(24);
  for (const group of Object.keys(GROUP_LABEL)) expect(TEMPLATES.filter((t) => t.group === group)).toHaveLength(3);
  expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(24);
  for (const template of TEMPLATES) {
    const analysis = script.analyze(template.source);
    expect(analysis.ok ? [] : analysis.diagnostics.map((d) => `${template.id} ${d.line}:${d.col} ${d.message}`)).toEqual([]);
    for (const name of template.functions) {
      expect(template.source, `${template.id} ${name}`).toContain(SERIES_NAMES.has(name) ? name : `${name}(`);
    }
  }
  expect(PHASE2_TEMPLATES.length).toBeGreaterThanOrEqual(4);
  for (const upcoming of PHASE2_TEMPLATES) {
    expect(upcoming.stage).toBe("Phase 2");
    expect(upcoming.group in GROUP_LABEL).toBe(true);
  }
});
