import { Fragment } from "react";
import { TableHead } from "../../ui/ColHead";
import { formatPct, formatWon, toneClass } from "../journalEngine";
import type { IncomeGrain, IncomeUnit, UnitLabel } from "./incomeModel";

interface Props {
  readonly grain: IncomeGrain;
  readonly units: readonly IncomeUnit[];
  readonly labels: readonly UnitLabel[];
  readonly soldCount: number;
  readonly counted: boolean;
  readonly hovered: number | null;
  readonly onHover: (index: number | null) => void;
  readonly canOpen: (unit: IncomeUnit) => boolean;
  readonly onOpen: (unit: IncomeUnit) => void;
}

const FIRST_HEAD: Readonly<Record<IncomeGrain, string>> = { day: "날짜", week: "주", month: "월", year: "연도" };
const amount = (value: number): string => formatWon(value, false);
const toneOf = (value: number): string | undefined => {
  const tone = toneClass(value);
  return tone === "" ? undefined : `jrn-${tone}`;
};

export function IncomeTable({ grain, units, labels, soldCount, counted, hovered, onHover, canOpen, onOpen }: Props) {
  const strongest = Math.max(1, ...units.map(({ pnl }) => Math.abs(pnl)));
  const rows = units.map((unit, index) => ({ unit, index: Math.min(index, soldCount), label: labels[index]! })).reverse();
  return (
    <table className="jrn-income-table" data-testid="income-table" onPointerLeave={() => onHover(null)}>
      <TableHead data-surface="page">
        <tr>
          <th scope="col">{FIRST_HEAD[grain]}</th>
          <th scope="col" data-align="end">거래</th>
          <th scope="col" data-align="end">매수 금액</th>
          <th scope="col" data-align="end">매도 금액</th>
          <th scope="col" data-align="end">수수료와 세금</th>
          <th scope="col" data-align="end">수익 금액</th>
          <th aria-hidden="true" />
          <th scope="col" data-align="end">수익률</th>
        </tr>
      </TableHead>
      <tbody>
        {rows.map(({ unit, index, label }, order) => {
          const opens = canOpen(unit);
          const heads = rows[order - 1]?.label.group !== label.group;
          const width = (Math.abs(unit.pnl) / strongest) * 50;
          const name = (
            <Fragment>
              <em>{heads || unit.heldName !== null ? label.groupText : ""}</em>
              {label.main !== "" && <span>{label.main}</span>}
              {label.note !== "" && <small>{label.note}</small>}
            </Fragment>
          );
          return (
            <tr
              key={unit.key}
              data-testid={`income-row-${unit.key}`}
              data-heads={heads ? "" : undefined}
              data-opens={opens ? "" : undefined}
              data-on={hovered === index ? "" : undefined}
              data-held={unit.heldName === null ? undefined : ""}
              onPointerEnter={() => onHover(index)}
              onClick={opens ? () => onOpen(unit) : undefined}
            >
              <th scope="row">
                {opens ? (
                  <button type="button" aria-label={`${label.full} 열기`} onFocus={() => onHover(index)} onBlur={() => onHover(null)}>
                    {name}
                  </button>
                ) : (
                  <div>{name}</div>
                )}
              </th>
              <td>{unit.heldName !== null ? "" : counted ? `${unit.count}건` : "—"}</td>
              <td>{amount(unit.buy)}</td>
              <td>
                {unit.heldName !== null && <small>평가</small>}
                {amount(unit.sell)}
              </td>
              <td>{`${unit.costEstimated ? "약 " : ""}${amount(unit.cost)}`}</td>
              <td className={toneOf(unit.pnl)}>{formatWon(unit.pnl)}</td>
              <td aria-hidden="true">
                <i className={unit.pnl < 0 ? "jrn-bg-dn" : "jrn-bg-up"} style={{ width: `${width}%`, left: `${unit.pnl < 0 ? 50 - width : 50}%` }} />
              </td>
              <td className={toneOf(unit.pnl)}>{unit.buy > 0 ? formatPct((unit.pnl / unit.buy) * 100) : "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
