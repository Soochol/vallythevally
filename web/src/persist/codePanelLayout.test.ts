import { expect, it } from "vitest";
import { DEFAULT_CODE_PANEL_LAYOUT, parseCodePanelLayout } from "./codePanelLayout";

it("저장한 폭과 사전 보임을 읽고, 없거나 틀린 값은 처음 값으로 둔다", () => {
  const kept = { chartShare: 0.35, dictionaryWidth: 320, dictionaryOpen: false };
  expect(parseCodePanelLayout(JSON.stringify(kept))).toEqual(kept);
  for (const raw of [null, undefined, "", "{", "3", '{"chartShare":1.4,"dictionaryWidth":-1,"dictionaryOpen":"yes"}']) {
    expect(parseCodePanelLayout(raw)).toEqual(DEFAULT_CODE_PANEL_LAYOUT);
  }
});
