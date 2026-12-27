import { create } from "zustand";
import { deviceStorage } from "../../lib/deviceStorage";
import { formatPrice } from "../../lib/format";
import type { RungAlert } from "../../stores/priceAlerts";
import { rungHeadline } from "./alertText";

const STORAGE_KEY = "vally.priceAlertNotice";

const supported = (): boolean => typeof Notification === "function";
const allowed = (): boolean => supported() && Notification.permission === "granted";
const storedOn = (): boolean => deviceStorage()?.getItem(STORAGE_KEY) === "on";

export const useBrowserNoticeStore = create<{ readonly on: boolean }>()(() => ({ on: storedOn() && allowed() }));

export type NoticeAnswer = "changed" | "blocked" | "unsupported";

export async function setBrowserNotice(on: boolean): Promise<NoticeAnswer> {
  if (on && !supported()) return "unsupported";
  if (on && !allowed() && (await Notification.requestPermission()) !== "granted") return "blocked";
  try {
    deviceStorage()?.setItem(STORAGE_KEY, on ? "on" : "off");
  } finally {
    useBrowserNoticeStore.setState({ on });
  }
  return "changed";
}

export function showNotice(title: string, options: { readonly body: string; readonly tag: string }, onOpen: () => void): void {
  if (!useBrowserNoticeStore.getState().on || !allowed()) return;
  try {
    const notice = new Notification(title, options);
    notice.onclick = () => {
      window.focus();
      notice.close();
      onOpen();
    };
  } catch {
    useBrowserNoticeStore.setState({ on: false });
  }
}

export const showBrowserNotice = (alert: RungAlert, onOpen: () => void): void =>
  showNotice(rungHeadline(alert), { body: `현재가 ${formatPrice(alert.ring.price, false)}원, 누르면 차트가 열립니다`, tag: alert.id }, onOpen);
