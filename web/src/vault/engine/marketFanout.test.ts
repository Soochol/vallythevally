import { describe, expect, test } from "vitest";
import { MarketFanout } from "./marketFanout";
import { makeTarget, type AppPort, type AppPortState } from "./serviceTypes";
import type { EngineCommandWire } from "./types";

function fakePort(): AppPort {
  return {
    postMessage: () => {},
  };
}

function portState(port: AppPort, partial: Partial<AppPortState>): AppPortState {
  return {
    windows: partial.windows ?? [],
    wants: partial.wants ?? [],
    held: partial.held ?? [],
    bookSymbols: partial.bookSymbols ?? [],
    venueBooks: partial.venueBooks ?? [],
    wantSet: partial.wantSet ?? new Set(),
    hidden: partial.hidden ?? false,
    measure: partial.measure ?? false,
    tabLock: partial.tabLock ?? null,
    cancelWatch: partial.cancelWatch ?? null,
    target: makeTarget(port, () => false),
  };
}

describe("MarketFanout.syncWants", () => {
  test("멀티탭 windows 경계와 venueBooks를 보이는 탭 우선으로 합치고 창 밖 종목은 제외한다", () => {
    const ports = new Map<AppPort, AppPortState>();
    const hidden = fakePort();
    const shown = fakePort();
    ports.set(hidden, portState(hidden, {
      windows: ["000001"],
      held: ["000002"],
      hidden: true,
      venueBooks: [
        { symbol: "000001", venue: "nxt" },
        { symbol: "000002", venue: "krx" },
      ],
    }));
    ports.set(shown, portState(shown, {
      windows: ["000003", "000001"],
      wants: ["000004"],
      venueBooks: [
        { symbol: "000003", venue: "krx" },
        { symbol: "000001", venue: "nxt" },
        { symbol: "000001", venue: "krx" },
        { symbol: "000004", venue: "nxt" },
      ],
    }));

    const fanout = new MarketFanout(
      { now: () => 0, setTimer: () => 0, clearTimer: () => {} },
      () => 0,
      ports,
    );
    const commands: EngineCommandWire[] = [];
    fanout.syncWants((command) => commands.push(command));
    expect(commands).toEqual([
      {
        type: "want_symbols",
        symbols: ["000003", "000001", "000004"],
        held: ["000002"],
        windows: 2,
        venueBooks: [
          { symbol: "000003", venue: "krx" },
          { symbol: "000001", venue: "nxt" },
          { symbol: "000001", venue: "krx" },
        ],
      },
    ]);

    commands.length = 0;
    ports.set(shown, portState(shown, {
      windows: ["000003", "000001", "000004"],
      venueBooks: [
        { symbol: "000003", venue: "krx" },
        { symbol: "000001", venue: "nxt" },
        { symbol: "000001", venue: "krx" },
        { symbol: "000004", venue: "nxt" },
      ],
    }));
    fanout.syncWants((command) => commands.push(command));
    expect(commands).toEqual([
      {
        type: "want_symbols",
        symbols: ["000003", "000001", "000004"],
        held: ["000002"],
        venueBooks: [
          { symbol: "000003", venue: "krx" },
          { symbol: "000001", venue: "nxt" },
          { symbol: "000001", venue: "krx" },
          { symbol: "000004", venue: "nxt" },
        ],
      },
    ]);
  });
});
