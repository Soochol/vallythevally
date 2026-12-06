import type { KiwoomKey } from "../../api/generated/KiwoomKey";

export function MarketKeyLine({ keys }: { keys: readonly KiwoomKey[] }) {
  const market = keys.find((key) => key.market);
  if (keys.length === 0) return null;
  return (
    <p className="text-m text-text-2" data-testid="market-key-line">
      시세 키 · {market ? <span className="font-semibold text-text">{market.alias}</span> : <span className="text-text-3">쓸 수 있는 키 없음</span>}
      <span className="ml-2 text-s text-text-3">쓸 수 있는 첫 키가 저절로 됩니다</span>
    </p>
  );
}
