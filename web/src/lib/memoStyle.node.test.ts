import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MEMO_ICONS_UNIQUE } from "../features/watch/memoIconCatalog";

describe("Rust-TS 아이콘 계약 일치", () => {
  test("crates/browser-contract/src/memo.rs의 MEMO_ICON_NAMES와 TS 카탈로그 아이콘 목록이 완전히 같다", () => {
    const rustSource = readFileSync(new URL("../../../crates/browser-contract/src/memo.rs", import.meta.url), "utf8");
    const block = rustSource.match(/pub const MEMO_ICON_NAMES:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/);
    expect(block).not.toBeNull();
    const rustIcons = [...block![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const tsIcons = [...MEMO_ICONS_UNIQUE.map((entry) => entry.name)].sort();
    expect(rustIcons).toEqual(tsIcons);
  });
});
