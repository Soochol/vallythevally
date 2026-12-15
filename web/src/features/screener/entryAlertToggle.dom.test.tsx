// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ENTRY_ALERT_STORAGE_KEY, entryAlertsOn, loadEntryAlertPrefs, useEntryAlertToggle } from "./entryAlert";
import { resetDomAfterEach } from "../../test/domSetup";

resetDomAfterEach();

function stubNotification(answer: NotificationPermission) {
  let permission: NotificationPermission = "default";
  const requestPermission = vi.fn(async () => {
    permission = answer;
    return answer;
  });
  vi.stubGlobal("Notification", class {
    static get permission() {
      return permission;
    }
    static requestPermission = requestPermission;
  });
  return requestPermission;
}

beforeEach(() => {
  window.localStorage.clear();
});

test("새 종목 알림은 소리와 브라우저 알림을 함께 켜고 끈다", async () => {
  stubNotification("granted");
  const { result } = renderHook(() => useEntryAlertToggle());
  expect(entryAlertsOn(result.current.prefs)).toBe(false);

  await act(async () => result.current.toggle());
  expect(result.current.prefs).toEqual({ sound: true, browser: true });
  expect(loadEntryAlertPrefs()).toEqual({ sound: true, browser: true });

  await act(async () => result.current.toggle());
  expect(result.current.prefs).toEqual({ sound: false, browser: false });
});

test("브라우저 알림 권한을 거부해도 소리는 켜진다", async () => {
  stubNotification("denied");
  const { result } = renderHook(() => useEntryAlertToggle());
  await act(async () => result.current.toggle());
  expect(result.current.access).toBe("denied");
  expect(result.current.prefs).toEqual({ sound: true, browser: false });
});

test("권한을 묻는 동안 다시 끄면 허용해도 꺼진 채로 남는다", async () => {
  let allow: (value: NotificationPermission) => void = () => {};
  vi.stubGlobal("Notification", class {
    static permission: NotificationPermission = "default";
    static requestPermission = () => new Promise<NotificationPermission>((resolve) => {
      allow = (value) => {
        this.permission = value;
        resolve(value);
      };
    });
  });
  const { result } = renderHook(() => useEntryAlertToggle());
  act(() => result.current.toggle());
  act(() => result.current.toggle());
  await act(async () => allow("granted"));
  expect(result.current.prefs).toEqual({ sound: false, browser: false });
});

test.each([{ sound: true, browser: false }, { sound: false, browser: true }])("전에 하나라도 켰으면 켜진 것으로 보고 한 번에 끈다: %o", async (saved) => {
  stubNotification("granted");
  window.localStorage.setItem(ENTRY_ALERT_STORAGE_KEY, JSON.stringify({ badge: false, ...saved }));
  const { result } = renderHook(() => useEntryAlertToggle());
  expect(entryAlertsOn(result.current.prefs)).toBe(true);
  await act(async () => result.current.toggle());
  expect(result.current.prefs).toEqual({ sound: false, browser: false });
});
