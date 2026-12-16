import { type HotkeyActionDef, keyLabel } from "../../lib/hotkeys";
import { CloseIcon, PlusIcon, WarningIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import { HotkeyKeyPieces } from "./HotkeyKeyPieces";
import { keyPieces } from "./hotkeysView";

export type HotkeyNotice =
  | { actionId: string; kind: "taken"; key: string; by: HotkeyActionDef }
  | { actionId: string; kind: "locked" | "owned"; key: string };

interface HotkeyActionRowProps {
  readonly action: HotkeyActionDef;
  readonly keys: readonly string[];
  readonly changed: boolean;
  readonly recording: boolean;
  readonly notice: HotkeyNotice | null;
  readonly noticeText: string;
  onRecord(): void;
  onRemove(key: string): void;
  onReset(): void;
  onKeep(): void;
  onMove(): void;
}

export function HotkeyActionRow({ action, keys, changed, recording, notice, noticeText, onRecord, onRemove, onReset, onKeep, onMove }: HotkeyActionRowProps) {
  return (
    <li data-action={action.id} data-recording={recording || undefined} data-notice={notice !== null || undefined} className="hk-row">
      <div className="hk-line">
        <span className="hk-name">
          <span data-hk-name>{action.name}</span>
          {action.desktopOnly && <Badge>데스크톱</Badge>}
          {changed && <Badge tone="accent">바꿈</Badge>}
        </span>
        <span className="hk-keys">
          {keys.length === 0 && !recording && <span className="text-s text-text-3">없음</span>}
          {keys.map((key) => (
            <span key={key} className="hk-key">
              <HotkeyKeyPieces pieces={keyPieces(key)} />
              <button type="button" className="icon-btn hk-key-remove" aria-label={`${action.name}에서 ${keyLabel(key)} 빼기`} onClick={() => onRemove(key)}>
                <CloseIcon size={12} />
              </button>
            </span>
          ))}
          {recording ? (
            <button type="button" className="ui-chip hk-recording" aria-label={`${action.name}에 키 더하기`} aria-pressed onClick={onRecord}>
              키를 누르세요 · Esc 취소
            </button>
          ) : (
            <button type="button" className="icon-btn hk-key-add" aria-label={`${action.name}에 키 더하기`} aria-pressed={false} onClick={onRecord}>
              <PlusIcon size={14} />
            </button>
          )}
        </span>
        {changed && <button type="button" className="btn-ghost btn-sm" onClick={onReset}>처음 값</button>}
      </div>
      {notice !== null && (
        <div role="status" data-tone="warning" className="ui-notice">
          <WarningIcon />
          <span className="ui-notice-text">{noticeText}</span>
          {notice.kind === "taken" && (
            <>
              <button type="button" className="btn btn-sm" onClick={onKeep}>그대로 두기</button>
              <button type="button" className="btn-primary btn-sm" onClick={onMove}>여기로 옮기기</button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
