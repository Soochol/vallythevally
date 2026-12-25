import { useId, useMemo, useState } from "react";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { DialogFrame } from "../../../ui/DialogParts";
import { CloseIcon, SearchIcon } from "../../../ui/icons";
import { EmptyState } from "../../overlay/State";
import { type FundFigures, searchFunds, sortFoundFunds } from "./fundSearch";

export function FundPicker({ funds, figures, title = "다른 ETF", onPick, onClose }: { funds: readonly EtfFundSummary[]; figures: FundFigures; title?: string; onPick: (code: string) => void; onClose: () => void }) {
  const titleId = useId();
  const [query, setQuery] = useState("");
  const found = useMemo(() => sortFoundFunds(searchFunds(funds, query), "cap", figures), [funds, query, figures]);
  return (
    <DialogFrame solid labelledBy={titleId} onClose={onClose} width="h-[min(560px,80dvh)] w-[min(560px,calc(100vw-32px))]">
      <form
        className="eb-dialog-head"
        onSubmit={(event) => {
          event.preventDefault();
          if (found[0] !== undefined) onPick(found[0].code);
        }}
      >
        <h2 id={titleId} className="text-l font-semibold">{title}</h2>
        <label className="eb-picker-search">
          <SearchIcon size={16} />
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ETF 이름이나 운용사" aria-label={`${title} 찾기`} autoComplete="off" spellCheck={false} />
        </label>
        <button type="button" className="icon-btn" aria-label={`${title} 찾기 닫기`} onClick={onClose}>
          <CloseIcon />
        </button>
      </form>
      <div className="eb-dialog-body">
        {found.length === 0 ? <EmptyState title="맞는 ETF가 없습니다" /> : found.map((fund) => (
          <button key={fund.code} type="button" className="eb-picker-row" data-code={fund.code} onClick={() => onPick(fund.code)}>
            <span className="eb-row-name">{fund.name}</span>
            <small>{fund.issuer}</small>
          </button>
        ))}
      </div>
    </DialogFrame>
  );
}
