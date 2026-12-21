import { describe, expect, it } from "vitest";
import { buildChatAvatarSpec, CHAT_AVATAR_PALETTES, seedOf } from "./chatAvatar";

describe("chatAvatar", () => {
  it("produces identical deterministic palette and candles for the same accountId", () => {
    const first = buildChatAvatarSpec("acct-alpha-1");
    const second = buildChatAvatarSpec("acct-alpha-1");
    expect(first).toEqual(second);
    expect(first.kind).toBe("account");
    if (first.kind === "account") {
      expect(CHAT_AVATAR_PALETTES).toContain(first.palette);
      expect(first.candles).toHaveLength(4);
      for (const candle of first.candles) {
        expect(candle.bodyHeight).toBeGreaterThanOrEqual(3);
        expect(candle.wickTop).toBeLessThan(candle.bodyTop);
        expect(candle.wickBottom).toBeGreaterThan(candle.bodyTop + candle.bodyHeight);
      }
    }
  });

  it("produces distinct candles across different accountIds", () => {
    const a = buildChatAvatarSpec("acct-user-1");
    const b = buildChatAvatarSpec("acct-user-2");
    const c = buildChatAvatarSpec("acct-user-3");
    expect(a.kind).toBe("account");
    expect(b.kind).toBe("account");
    expect(c.kind).toBe("account");
    expect(a).not.toEqual(b);
    expect(b).not.toEqual(c);
    expect(seedOf("acct-user-1")).not.toBe(seedOf("acct-user-2"));
  });

  it("returns the same common withdrawn avatar spec when accountId is null or empty", () => {
    const withdrawnA = buildChatAvatarSpec(null);
    const withdrawnB = buildChatAvatarSpec(null);
    const withdrawnEmpty = buildChatAvatarSpec("");
    expect(withdrawnA.kind).toBe("withdrawn");
    expect(withdrawnA).toEqual(withdrawnB);
    expect(withdrawnA).toEqual(withdrawnEmpty);
    if (withdrawnA.kind === "withdrawn") {
      expect(withdrawnA.candles).toHaveLength(4);
    }
  });

  it("returns operator spec when isOperator is true regardless of accountId", () => {
    expect(buildChatAvatarSpec("acct-op", true)).toEqual({ kind: "operator" });
    expect(buildChatAvatarSpec(null, true)).toEqual({ kind: "operator" });
  });
});
