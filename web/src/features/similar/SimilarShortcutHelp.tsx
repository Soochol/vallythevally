import { useEffect } from "react";
import "./similar.css";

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
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="sim-modal-backdrop"
      data-testid="similar-shortcut-help"
      role="dialog"
      aria-modal="true"
      aria-label="유사 패턴 단축키"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sim-modal sim-modal-sm">
        <div className="sim-modal-head">
          <h3 className="sim-modal-title">유사 패턴 단축키</h3>
          <button type="button" className="sim-nav-icon-btn" aria-label="닫기" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="sim-shortcut-list">
          {SHORTCUTS.map((item) => (
            <div key={item.keys} className="sim-shortcut-row">
              <kbd className="sim-kbd">{item.keys}</kbd>
              <span className="sim-shortcut-label">{item.label}</span>
              <span className="sim-shortcut-scope">{item.scope}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
