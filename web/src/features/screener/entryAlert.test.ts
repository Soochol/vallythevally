import { describe, expect, test, vi } from "vitest";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import {
  DEFAULT_ENTRY_ALERT_PREFS,
  ENTRY_ALERT_STORAGE_KEY,
  formatEntryAnnouncement,
  formatEntryNotification,
  loadEntryAlertPrefs,
  notifyScreenerEntries,
  parseEntryAlertPrefs,
  saveEntryAlertPrefs,
  SCREENER_ENTRY_TONES,
} from "./entryAlert";

function row(symbol: string, name: string): ScreenerRow {
  return {
    symbol,
    name,
    close: 70_000,
    changeRate: 2.5,
    matchedDate: "2026-11-12",
    latestBarDate: "2026-11-12",
    provisional: false,
  };
}

describe("entryAlert 설정·문구·발송", () => {
  test("기본 설정은 배지만 켜고 소리·브라우저 알림은 끈다", () => {
    expect(DEFAULT_ENTRY_ALERT_PREFS).toEqual({ badge: true, sound: false, browser: false });
    expect(parseEntryAlertPrefs(null)).toEqual(DEFAULT_ENTRY_ALERT_PREFS);
    expect(parseEntryAlertPrefs({ badge: false, sound: true, browser: "yes" })).toEqual({
      badge: false,
      sound: true,
      browser: false,
    });
  });

  test("저장소 읽기·쓰기가 경계 오류를 삼키고 유효한 값을 복원한다", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };
    saveEntryAlertPrefs({ badge: true, sound: true, browser: false }, storage);
    expect(loadEntryAlertPrefs(storage)).toEqual({ badge: true, sound: true, browser: false });

    store.set(ENTRY_ALERT_STORAGE_KEY, "{broken");
    expect(loadEntryAlertPrefs(storage)).toEqual(DEFAULT_ENTRY_ALERT_PREFS);
  });

  test("aria-live 문구와 브라우저 알림 본문을 진입 건수에 맞게 묶어 만든다", () => {
    const rows = [
      row("005930", "삼성전자"),
      row("000660", "SK하이닉스"),
      row("035420", "NAVER"),
      row("035720", "카카오"),
    ];
    expect(formatEntryAnnouncement([])).toBe("");
    expect(formatEntryAnnouncement(rows.slice(0, 1))).toBe("신규 진입 1종목 · 삼성전자");
    expect(formatEntryAnnouncement(rows.slice(0, 3))).toBe("신규 진입 3종목");

    expect(formatEntryNotification("신고가", [])).toBeNull();
    expect(formatEntryNotification("신고가", rows.slice(0, 2))).toEqual({
      title: "신고가 · 신규 진입 2종목",
      body: "삼성전자, SK하이닉스",
    });
    expect(formatEntryNotification("신고가", rows)).toEqual({
      title: "신고가 · 신규 진입 4종목",
      body: "삼성전자, SK하이닉스, NAVER 외 1종목",
    });
  });

  test("진입 종목이 있을 때만 활성화된 소리·브라우저 알림을 호출한다", () => {
    const play = vi.fn(() => true);
    const create = vi.fn();

    const empty = notifyScreenerEntries({
      screenId: "s1",
      screenName: "신고가",
      enteredRows: [],
      prefs: { badge: true, sound: true, browser: true },
      runtime: { player: { play }, notification: { permission: "granted", create } },
    });
    expect(empty).toEqual({ announcement: "", sounded: false, notified: false });
    expect(play).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    const entered = [row("005930", "삼성전자"), row("000660", "SK하이닉스"), row("035420", "NAVER")];
    const badgeOnly = notifyScreenerEntries({
      screenId: "s1",
      screenName: "신고가",
      enteredRows: entered,
      prefs: DEFAULT_ENTRY_ALERT_PREFS,
      runtime: { player: { play }, notification: { permission: "granted", create } },
    });
    expect(badgeOnly).toEqual({ announcement: "신규 진입 3종목", sounded: false, notified: false });
    expect(play).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    const allOn = notifyScreenerEntries({
      screenId: "s1",
      screenName: "신고가",
      enteredRows: entered,
      prefs: { badge: true, sound: true, browser: true },
      runtime: { player: { play }, notification: { permission: "granted", create } },
    });
    expect(allOn).toEqual({ announcement: "신규 진입 3종목", sounded: true, notified: true });
    expect(play).toHaveBeenCalledWith(SCREENER_ENTRY_TONES);
    expect(create).toHaveBeenCalledWith("신고가 · 신규 진입 3종목", {
      body: "삼성전자, SK하이닉스, NAVER",
      tag: "screener-entry-s1",
    });

    create.mockClear();
    const denied = notifyScreenerEntries({
      screenId: "s1",
      screenName: "신고가",
      enteredRows: entered,
      prefs: { badge: true, sound: false, browser: true },
      runtime: { player: { play }, notification: { permission: "denied", create } },
    });
    expect(denied.notified).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
});
