import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import init, { computeForensics } from "../wasm/journal/journal.js";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../wasm/journal/journal_bg.wasm", import.meta.url)) });
});

describe("journal-wasm computeForensics", () => {
  test("computes MFE/MAE and program delta from 1m bars and marks missing day uncollected", () => {
    const startSec = Math.floor(Date.parse("2026-11-06T09:00:00+09:00") / 1000);
    const input = {
      date: "20261106",
      account: "acc_test",
      fills: [
        {
          orderNo: "B1",
          code: "005930",
          name: "삼성전자",
          side: "buy",
          quantity: 20,
          price: 70_000,
          time: "09:05:00",
        },
        {
          orderNo: "B2",
          code: "000660",
          name: "SK하이닉스",
          side: "buy",
          quantity: 10,
          price: 200_000,
          time: "09:05:00",
        },
      ],
      symbols: {
        "005930": {
          bars: [
            { t: startSec + 300, open: 70_000, high: 70_200, low: 69_700, close: 70_100, volume: 1_000 },
            { t: startSec + 360, open: 70_100, high: 71_400, low: 70_000, close: 71_200, volume: 1_500 },
            { t: startSec + 420, open: 71_200, high: 71_500, low: 69_650, close: 71_000, volume: 1_200 },
          ],
          program: [
            { recvMs: (startSec + 240) * 1000, secs: 9 * 3600 + 240, netBuyAmountMillionWon: 100, netBuyAmountChangeMillionWon: 100 },
            { recvMs: (startSec + 420) * 1000, secs: 9 * 3600 + 420, netBuyAmountMillionWon: 260, netBuyAmountChangeMillionWon: 160 },
          ],
          microEvents: [],
        },
        "000660": {
          bars: [],
          program: [],
          microEvents: [],
        },
      },
    };

    const result = computeForensics(JSON.stringify(input)) as ExecutionForensics;
    expect(result.items).toHaveLength(2);

    const samsung = result.items.find((item) => item.orderNo === "B1")!;
    expect(samsung.collected).toBe(true);
    expect(samsung.mfePct).not.toBeNull();
    expect(samsung.mfePct!).toBeGreaterThan(2.0);
    expect(samsung.maePct).not.toBeNull();
    expect(samsung.maePct!).toBeLessThan(0);
    expect(samsung.programDeltaMillionWon).toBe(160);

    const hynix = result.items.find((item) => item.orderNo === "B2")!;
    expect(hynix.collected).toBe(false);
    expect(hynix.mfePct).toBeNull();
    expect(hynix.maePct).toBeNull();
  });
});
