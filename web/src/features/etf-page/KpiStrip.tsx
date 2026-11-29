import type { CSSProperties, ReactNode } from "react";
import { HelpTip } from "./HelpTip";

export interface KpiCell {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  help?: string;
  valueClassName?: string;
  valueDirection?: "up" | "down" | "flat";
}

interface KpiStripProps {
  label: string;
  cells: readonly KpiCell[];
  wide?: boolean;
}

export function KpiStrip({ label, cells, wide = true }: KpiStripProps) {
  return (
    <dl
      className={wide ? "etf-card etf-card-wide etf-kpis" : "etf-card etf-kpis"}
      data-kind="kpis"
      data-count={cells.length}
      style={{ "--etf-kpi-count": cells.length } as CSSProperties}
      aria-label={label}
    >
      {cells.map((cell) => (
        <div key={cell.label} className="etf-summary-cell">
          <dt>
            {cell.label}
            {cell.help !== undefined && <HelpTip label={`${cell.label} 설명`} text={cell.help} />}
          </dt>
          <dd className={cell.valueClassName} data-direction={cell.valueDirection}>
            {cell.value}
          </dd>
          {cell.sub !== undefined && <dd className="etf-summary-sub">{cell.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}
