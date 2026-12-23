import { Fragment, useId } from "react";
import { DialogFrame } from "../../../ui/DialogParts";
import { keyParts } from "../../hotkey-sheet/sheetRows";
import { Kbd } from "../../ui/Kbd";
import { BACKTEST_KEYS } from "../keys";

export function KeySheet({ onAllKeys, onClose }: { onAllKeys: () => void; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame solid panelClassName="bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(560px,calc(100vw-32px))] max-h-[88dvh]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>백테스트 단축키</h2>
        <button type="button" className="btn" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body">
        <ul className="bt-keys" aria-label="백테스트 단축키">
          {BACKTEST_KEYS.map((row) => (
            <li key={row.name}>
              <span>{row.name}</span>
              <span className="bt-keys-combo">
                {row.keys.map((label, i) => (
                  <Fragment key={label}>
                    {i > 0 && <span className="bt-muted">·</span>}
                    {keyParts(label).map((part) => (
                      <Kbd key={part}>{part}</Kbd>
                    ))}
                  </Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <div className="bt-dialog-actions">
          <button type="button" className="btn" onClick={onAllKeys}>
            전체 단축키
          </button>
        </div>
      </div>
    </DialogFrame>
  );
}
