import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import type { MarketOverviewSessionDna } from "../../api/generated/MarketOverviewSessionDna";
import { useMarketPro } from "../../session/marketOverview";
import { Badge } from "../ui/Badge";
import { CardShell, EmptyNote, Loaded, PartView, ScopeBasisBadge, SnapshotBadge } from "./CardPart";
import { formatCount, signedEok, toneOf } from "./marketFormat";
import {
  SESSION_FUTURES_SUBJECTS,
  SESSION_SUBJECTS,
  sessionBarPercent,
  sessionFuturesMaxAbsEok,
  sessionFuturesWindowNote,
  sessionMaxAbsEok,
} from "./proFormat";

const DNA_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-dna)" } as const;

function SessionDnaBody({ dna }: { dna: MarketOverviewSessionDna }) {
  const maxAbs = sessionMaxAbsEok(dna.windows);
  const futuresMaxAbs = sessionFuturesMaxAbsEok(dna.windows);

  return (
    <div className="mk-dna-wrap">
      {dna.windows.length === 0 ? (
        <EmptyNote>세션 구간 표본이 없습니다</EmptyNote>
      ) : (
        <ol className="mk-dna-grid" aria-label="장중 6구간 수급 타임라인">
          {dna.windows.map((window) => {
            const active = dna.activeWindow === window.id;
            const futures = window.futures;
            const futuresNote = sessionFuturesWindowNote(window.id);
            return (
              <li
                key={window.id}
                className="mk-dna-window"
                data-window={window.id}
                data-active={active ? "true" : "false"}
              >
                <div className="mk-dna-win-head">
                  <div className="mk-dna-win-title">
                    <strong>{window.label}</strong>
                    {active && <span className="mk-dna-live">진행 중</span>}
                  </div>
                  <span className="mk-dna-win-time mk-num">{window.timeRange}</span>
                </div>
                <ul className="mk-dna-bars" aria-label={`${window.label} 주체별 증감`}>
                  {SESSION_SUBJECTS.map((subject) => {
                    const value = window[subject.key];
                    const tone = toneOf(value);
                    const widthPct = sessionBarPercent(value, maxAbs);
                    return (
                      <li key={subject.id} className="mk-dna-bar-row" data-subject={subject.id}>
                        <span className="mk-dna-subj">{subject.label}</span>
                        <span className="mk-dna-track">
                          {widthPct > 0 && (
                            <i
                              data-side={tone}
                              style={
                                value >= 0
                                  ? { left: "50%", width: `${widthPct / 2}%` }
                                  : { right: "50%", width: `${widthPct / 2}%` }
                              }
                            />
                          )}
                        </span>
                        <span className="mk-dna-val mk-num" data-tone={tone}>
                          {signedEok(value)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {futures !== undefined && (
                  <div className="mk-dna-fut" data-traded={futures.traded ? "true" : "false"}>
                    <div className="mk-dna-fut-head">
                      <span>지수선물</span>
                      {futuresNote !== "" && <span className="mk-num">{futuresNote}</span>}
                    </div>
                    {futures.traded ? (
                      <ul className="mk-dna-bars" aria-label={`${window.label} 지수선물 증감`}>
                        {SESSION_FUTURES_SUBJECTS.map((subject) => {
                          const value = futures[subject.key];
                          const tone = toneOf(value);
                          const widthPct = sessionBarPercent(value, futuresMaxAbs);
                          return (
                            <li key={subject.id} className="mk-dna-bar-row" data-subject={subject.id} data-futures="true">
                              <span className="mk-dna-subj">{subject.label}</span>
                              <span className="mk-dna-track">
                                {widthPct > 0 && (
                                  <i
                                    data-side={tone}
                                    data-futures="true"
                                    style={
                                      value >= 0
                                        ? { left: "50%", width: `${widthPct / 2}%` }
                                        : { right: "50%", width: `${widthPct / 2}%` }
                                    }
                                  />
                                )}
                              </span>
                              <span className="mk-dna-val mk-num" data-tone={tone}>
                                {signedEok(value)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <div className="mk-dna-fut-na">선물 미거래</div>
                    )}
                  </div>
                )}
                <span className="mk-dna-samples mk-num">
                  표본 {formatCount(window.sampleCount)}건
                  {futures?.traded && ` · 선물 ${formatCount(futures.sampleCount)}`}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export function SessionDnaCard({ scope, enabled }: { scope: MarketOverviewScope; enabled: boolean }) {
  const query = useMarketPro(scope, { enabled });
  const dna = query.data?.sessionDna.status === "ok" ? query.data.sessionDna.value : null;
  const day = dna?.day ?? null;
  const hasFutures = dna !== null && dna.windows.some((window) => window.futures !== undefined);

  return (
    <CardShell
      title="장중 세션 DNA"
      card="session-dna"
      basis={
        <>
          <ScopeBasisBadge scope={scope} />
          {hasFutures && <Badge>+ 코스피200 선물</Badge>}
          {dna !== null && !hasFutures && scope === "kosdaq" && <Badge>지수선물은 코스피·전체 범위에서</Badge>}
          <SnapshotBadge day={dna?.snapshotDay} />
        </>
      }
      controls={<span className="mk-card-meta mk-num">{day === null ? "08:00–20:00 KST" : `${day} · 08:00–20:00 KST`}</span>}
    >
      <Loaded query={query} label="장중 세션 DNA" skeleton={DNA_SKELETON}>
        {(card) => (
          <PartView part={card.sessionDna} onRetry={() => void query.refetch()}>
            {(dna) => <SessionDnaBody dna={dna} />}
          </PartView>
        )}
      </Loaded>
    </CardShell>
  );
}
