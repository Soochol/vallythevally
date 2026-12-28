import { REOPEN_CODE_KEY } from "../../stores/codePanel";

export type ReopenMarker =
  | { readonly kind: "mine"; readonly id: string; readonly onChart: boolean }
  | { readonly kind: "builtin"; readonly configId: string; readonly cellId: string; readonly draft: string };

export function takeReopenMarker(): ReopenMarker | null {
  try {
    const marker = JSON.parse(sessionStorage.getItem(REOPEN_CODE_KEY) ?? "null") as Record<string, unknown> | null;
    sessionStorage.removeItem(REOPEN_CODE_KEY);
    const { id, onChart, configId, cellId, draft } = marker ?? {};
    if (typeof configId === "string" && typeof cellId === "string" && typeof draft === "string") return { kind: "builtin", configId, cellId, draft };
    return typeof id === "string" ? { kind: "mine", id, onChart: onChart === true } : null;
  } catch {
    return null;
  }
}

export function keepReopenMarker(marker: ReopenMarker): void {
  try {
    sessionStorage.setItem(REOPEN_CODE_KEY, JSON.stringify(marker));
  } catch (error) {
    console.warn("로그인 뒤에 코드 판을 다시 열 표시를 남기지 못했습니다", error);
  }
}
