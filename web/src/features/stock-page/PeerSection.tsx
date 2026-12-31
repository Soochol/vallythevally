import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent } from "../../lib/format";
import { readableThemeName, toneOf } from "../market-page/marketFormat";
import { SectionHead } from "./SectionHead";
import { PEER_DAYS, peerHeadline, type PeerRate, type ThemePeers } from "./stockPageModel";

export function PeerSection({ code, peers, rates }: { readonly code: SymbolCode; readonly peers: ThemePeers; readonly rates: readonly PeerRate[] }) {
  const changes = rates.map(({ rate }) => rate);
  const [lowest, highest] = [Math.min(0, ...changes), Math.max(0, ...changes)];
  const span = highest - lowest || 1;
  const zero = (-lowest / span) * 100;
  return (
    <section className="page-section stock-section" aria-label="같은 테마 종목">
      <SectionHead name="같은 테마 종목" headline={peerHeadline(rates, code)} />
      <p className="stock-note">{readableThemeName(peers.theme)} 테마의 최근 {PEER_DAYS}거래일 등락률입니다{peers.omitted > 0 && `. 거래대금이 적은 ${peers.omitted}종목은 뺐습니다`}</p>
      <ul className="stock-peers">
        {rates.map((peer) => (
          <li key={peer.code} data-self={peer.code === code ? "" : undefined}>
            <span>{peer.name}</span>
            <i><u data-side={toneOf(peer.rate)} style={{ left: `${peer.rate < 0 ? zero - (-peer.rate / span) * 100 : zero}%`, width: `${(Math.abs(peer.rate) / span) * 100}%` }} /></i>
            <b data-tone={toneOf(peer.rate)}>{formatPercent(peer.rate)}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}
