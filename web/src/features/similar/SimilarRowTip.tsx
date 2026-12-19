import type { SearchSession, VisibleMatchRow } from "../../stores/similar";
import { buildConfirmNotes, formatCompactRange } from "../../stores/similarExplain";
import { Popover } from "../../ui/Popover";

interface SimilarRowTipProps {
  session: SearchSession;
  row: VisibleMatchRow;
  anchor: HTMLElement;
  onClose: () => void;
}

function factorText(value: number | null): string {
  return value !== null && Number.isFinite(value) ? String(Math.round(value)) : "—";
}

export function SimilarRowTip({ session, row, anchor, onClose }: SimilarRowTipProps) {
  const { match } = row;
  const { components } = match;
  const factors: readonly (readonly [string, number | null])[] = [
    ["몸통", components.body],
    ["꼬리", components.tail],
    ["갭", components.gap],
    ["이평 위치", components.maPosition],
    ["거래량", components.volume],
  ];
  const notes = buildConfirmNotes(session.reference, match, session.filters);

  return (
    <Popover
      key={row.key}
      anchorRect={() => anchor.getBoundingClientRect()}
      role="tooltip"
      focus={false}
      dismiss={false}
      restoreFocus={false}
      onClose={onClose}
      className="ui-tooltip sim-row-tip"
      data-testid="similar-row-tip"
    >
      <div className="sim-row-tip-title">
        {match.name} · {formatCompactRange(match.start, match.end)}
      </div>
      <div className="sim-row-tip-factors">
        {factors.map(([label, value]) => (
          <span key={label} className="sim-row-tip-factor" data-off={value === null ? "" : undefined}>
            <span>{label}</span>
            <b>{factorText(value)}</b>
          </span>
        ))}
      </div>
      {notes.length > 0 && <div className="sim-row-tip-notes">{notes.join(" · ")}</div>}
    </Popover>
  );
}
