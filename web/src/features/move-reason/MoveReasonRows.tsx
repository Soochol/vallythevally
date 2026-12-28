import type { MoveReasonRow } from "./moveReasonModel";

export function MoveReasonRows({ rows }: { readonly rows: readonly MoveReasonRow[] }) {
  return (
    <ul className="move-reason-shown flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.key} data-testid="move-reason-row" className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2 text-xs text-text-3">
            <span className="font-medium">{row.label}</span>
            <span>{row.since}</span>
          </div>
          <p className="text-b font-medium text-text">{row.message}</p>
          <p className="text-s text-text-2">{row.source}</p>
          {row.peers.length > 0 && (
            <p className="text-s text-text-2">
              {row.peers.map((peer, index) => (
                <span key={peer.name}>
                  {index > 0 && " · "}
                  <span className="whitespace-nowrap">
                    {peer.name} <span className={peer.up ? "text-up" : "text-down"}>{peer.change}</span>
                  </span>
                </span>
              ))}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
