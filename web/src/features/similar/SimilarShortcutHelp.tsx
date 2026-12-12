import { useId } from "react";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { Kbd } from "../ui/Kbd";
import "./similar.css";
import "./similarLibrary.css";

interface SimilarShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: readonly { readonly keys: string; readonly label: string; readonly scope: string }[] = [
  { keys: "↑ ↓ / j k", label: "사례 훑기 (차트 연동 이동)", scope: "유사 패턴 창" },
  { keys: "[ / ]", label: "이전 · 다음 사례", scope: "창 · 사례 차트" },
  { keys: "Enter", label: "커서 사례로 차트 이동", scope: "유사 패턴 창" },
  { keys: "Esc", label: "팝오버 닫기 → 둘러보기 복귀 → 기준 패턴", scope: "전역" },
  { keys: "B", label: "커서 사례 북마크 (★)", scope: "창 · 사례 차트" },
  { keys: "Shift + 끌기", label: "언제든 차트 구간 선택 (3~15봉)", scope: "연동 차트" },
  { keys: "S / L / R", label: "저장 / 저장된 패턴 / 최근 5봉", scope: "유사 패턴 창" },
  { keys: "?", label: "유사 패턴 단축키 도움말", scope: "유사 패턴 창" },
];

export function SimilarShortcutHelp({ open, onClose }: SimilarShortcutHelpProps) {
  const titleId = useId();
  if (!open) return null;

  return (
    <DialogFrame
      solid
      panelClassName="dialog-raised"
      labelledBy={titleId}
      onClose={onClose}
      width="w-[min(420px,calc(100vw-32px))]"
    >
      <div data-testid="similar-shortcut-help">
        <div className="sim-modal-head">
          <h3 id={titleId} className="sim-modal-title">유사 패턴 단축키</h3>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="sim-shortcut-list">
          {SHORTCUTS.map((item) => (
            <div key={item.keys} className="sim-shortcut-row">
              <Kbd variant="box">{item.keys}</Kbd>
              <span className="sim-shortcut-label">{item.label}</span>
              <span className="sim-shortcut-scope">{item.scope}</span>
            </div>
          ))}
        </div>
      </div>
    </DialogFrame>
  );
}
