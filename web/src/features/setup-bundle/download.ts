import { KST_OFFSET_SECONDS } from "../../lib/kst";
import { serverNow, useServerClock } from "../../api/serverClock";

export function downloadJson(data: unknown, fileName: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function dateStamp(): string {
  const kst = new Date(serverNow(useServerClock.getState().serverTimeOrigin) + KST_OFFSET_SECONDS * 1000);
  const [day = "", time = ""] = kst.toISOString().slice(0, 19).split("T");
  return `${day}_${time.replaceAll(":", "-")}`;
}
