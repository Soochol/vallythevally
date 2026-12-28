import { type RefObject, useId } from "react";
import { trapTab } from "../../ui/DialogParts";
import { Popover } from "../../ui/Popover";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import "./similar.css";
import "./similarLibrary.css";

interface SimilarShortcutHelpProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

interface Shortcut {
  readonly keys: string;
  readonly label: string;
}

interface ShortcutScope {
  readonly scope: string;
  readonly items: readonly Shortcut[];
}

const SHORTCUT_SCOPES: readonly ShortcutScope[] = [
  {
    scope: "유사 패턴 창",
    items: [
      { keys: "↑ ↓ / j k", label: "사례 훑기 (차트도 함께 이동)" },
      { keys: "Enter", label: "커서 사례로 차트 이동" },
      { keys: "S / L / R", label: "저장 / 찾을 모양 / 최근 5봉" },
      { keys: "?", label: "유사 패턴 단축키 도움말" },
    ],
  },
  {
    scope: "창 · 사례 차트",
    items: [
      { keys: "[ / ]", label: "이전 · 다음 사례" },
      { keys: "B", label: "사례 별표" },
    ],
  },
  {
    scope: "연동 차트",
    items: [
      { keys: "띠 끌기", label: "찾을 구간 옮기기·늘리기 (3~15봉)" },
      { keys: "Shift + 끌기", label: "새 구간 고르기 (3~15봉)" },
    ],
  },
  {
    scope: "전역",
    items: [{ keys: "Esc", label: "팝오버 닫기 → 둘러보기 복귀 → 기준" }],
  },
];

export function SimilarShortcutHelp({ open, anchorRef, onClose }: SimilarShortcutHelpProps) {
  const titleId = useId();
  if (!open) return null;

  return (
    <Popover
      solid
      anchorRect={() => anchorRef.current?.getBoundingClientRect()}
      isInside={(target) => anchorRef.current?.contains(target) === true}
      placement="bottom"
      onClose={onClose}
      className="sim-help-pop"
      data-testid="similar-shortcut-help"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={trapTab}
    >
      <PopoverFrame head={{ title: <span id={titleId}>단축키</span>, aside: "유사 패턴", onClose }}>
        {SHORTCUT_SCOPES.map((group) => (
          <PopGroup key={group.scope} label={group.scope}>
            {group.items.map((item) => (
              <div key={item.keys} className="sim-shortcut-row">
                <b className="sim-shortcut-keys">{item.keys}</b>
                <span>{item.label}</span>
              </div>
            ))}
          </PopGroup>
        ))}
      </PopoverFrame>
    </Popover>
  );
}
