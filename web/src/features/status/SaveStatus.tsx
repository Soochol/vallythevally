import { retryFailedSaves } from "../../persist/autosave";
import { type SaveIndicator, saveIndicator } from "../../persist/saveStatus";
import { usePersistStore } from "../../stores/persist";
import { useDrawingSave } from "../../chart/drawings/sync";
import { layoutMenu } from "../layouts/presentation";
import { STATUS_BUTTON } from "./statusButton";

export const retryAll = () => {
  retryFailedSaves();
  useDrawingSave.getState().retry();
  const layoutSave = usePersistStore.getState().saves.layout;
  if (layoutSave.kind === "failed" && layoutSave.reason === "error") {
    void layoutMenu.save();
  }
};

export function useSaveView(): { indicator: SaveIndicator; offline: string | null } {
  const saves = usePersistStore((s) => s.saves);
  const phase = usePersistStore((s) => s.phase);
  const drawing = useDrawingSave((s) => s.state);
  return { indicator: saveIndicator(saves, drawing), offline: phase.kind === "offline" ? phase.message : null };
}

export function saveFailureText(indicator: SaveIndicator): string | null {
  switch (indicator.kind) {
    case "failed":
      return "저장하지 못했습니다";
    case "tooLarge":
      return `저장하지 못했습니다: 설정이 64KB를 넘습니다${indicator.hint ? `. ${indicator.hint}` : ""}`;
    default:
      return null;
  }
}

export function PhoneSaveBand() {
  const { indicator, offline } = useSaveView();
  const text = offline ?? saveFailureText(indicator);
  if (!text) return null;
  return (
    <div role="alert" data-testid="phone-save-band" className="fixed inset-x-0 bottom-[var(--safe-bottom)] z-40 hidden items-center gap-2 border-t border-warning bg-[color-mix(in_srgb,var(--warning)_24%,var(--surface))] py-2 pl-[calc(var(--size-12)+var(--safe-left))] pr-[calc(var(--size-12)+var(--safe-right))] text-s text-text phone:flex phone-land:bottom-[var(--safe-bottom)] phone-land:left-[var(--safe-left)] phone-land:pl-3">
      <span className="min-w-0 flex-1">{text}</span>
      {(offline || indicator.kind === "failed") && (
        <button type="button" className={STATUS_BUTTON} onClick={offline ? () => location.reload() : retryAll}>
          {offline ? "다시 불러오기" : "다시 시도"}
        </button>
      )}
    </div>
  );
}
