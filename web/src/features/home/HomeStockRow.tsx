import type { ReactNode } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { SymbolMark } from "../list/SymbolMark";

export function HomeStockRow({
  code,
  name,
  detail,
  value,
  children,
  onPick,
}: {
  readonly code: SymbolCode;
  readonly name: string;
  readonly detail: ReactNode;
  readonly value: ReactNode;
  readonly children?: ReactNode;
  readonly onPick: () => void;
}) {
  return (
    <button type="button" className="home-row" data-home-symbol={code} data-opens-chart="" onClick={onPick}>
      <SymbolMark code={code} name={name} size="list" />
      <span className="home-row-identity">
        <span className="home-row-name">{name}</span>
        <span className="home-row-detail num">{detail}</span>
      </span>
      <span className="home-row-value num">{value}</span>
      {children}
    </button>
  );
}
