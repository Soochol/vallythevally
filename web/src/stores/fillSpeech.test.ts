import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFillSpeech, FILL_GATHER_MS, FILL_REPEAT_QUIET_MS } from "./fillSpeech";

const samsung = { orderNo: "1", side: "buy", name: "삼성전자" } as const;
const hynix = { orderNo: "2", side: "sell", name: "SK하이닉스" } as const;

describe("체결을 말로 읽기", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setUp = () => {
    const spoken: string[] = [];
    const playBase = vi.fn();
    return { spoken, playBase, speech: createFillSpeech({ speak: (sentence) => spoken.push(sentence), playBase }) };
  };

  it("잠깐 사이에 온 여러 체결을 한 번에 읽는다", () => {
    const { spoken, speech } = setUp();
    speech.begin();
    speech.note(samsung);
    speech.begin();
    speech.note(hynix);
    vi.advanceTimersByTime(FILL_GATHER_MS);
    expect(spoken).toEqual(["삼성전자 매수 주문이 체결되었습니다. SK하이닉스 매도 주문이 체결되었습니다"]);
  });

  it("같은 주문이 나뉘어 체결되면 되풀이해 읽지 않는다", () => {
    const { spoken, playBase, speech } = setUp();
    const fill = () => {
      speech.begin();
      speech.note(samsung);
      vi.advanceTimersByTime(FILL_GATHER_MS);
    };
    fill();
    fill();
    expect(spoken).toHaveLength(1);
    expect(playBase).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FILL_REPEAT_QUIET_MS);
    fill();
    expect(spoken).toHaveLength(2);
  });

  it("어느 주문인지 모르면 기본 소리를 낸다", () => {
    const { spoken, playBase, speech } = setUp();
    speech.begin();
    vi.advanceTimersByTime(FILL_GATHER_MS);
    expect(spoken).toEqual([]);
    expect(playBase).toHaveBeenCalledTimes(1);
  });
});
