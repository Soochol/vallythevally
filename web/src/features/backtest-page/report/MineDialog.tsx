import { useEffect, useId, useRef, useState } from "react";
import type { StrategySummary } from "../../../api/generated/StrategySummary";
import { runBacktest } from "../../../api/backtest";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { DialogFrame } from "../../../ui/DialogParts";
import { CloseIcon } from "../../../ui/icons";
import { EmptyState, Skeleton } from "../../overlay/State";
import { formatPercent } from "../compare";
import { newId } from "../drawer";
import type { Strategies } from "./useStrategies";
import { Sparkline } from "./Sparkline";
import { object } from "../../../lib/josa";

interface Props {
  strategies: Strategies;
  curveOf: (name: string) => number[] | null;
  onPin: (name: string, result: BacktestResult, source: string) => void;
  onRunning: (running: boolean) => void;
  onClose: () => void;
}

const savedOn = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });

function lastRunText(summary: StrategySummary): string {
  const run = summary.lastRun;
  return run ? `한 해 ${formatPercent(run.cagr)} · 가장 크게 준 폭 ${formatPercent(-run.maxDrawdown)} · ${run.trades.toLocaleString("ko-KR")}번 매매` : "아직 돌린 기록이 없습니다";
}

export function MineDialog({ strategies, curveOf, onPin, onRunning, onClose }: Props) {
  const titleId = useId();
  const [session] = useState(newId);
  const [overlaying, setOverlaying] = useState(false);
  const { list, listFailure, openedId, armed, note, refresh, disarm } = strategies;
  const unread = list === null && listFailure !== null;
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const closeSelf = () => {
    if (shown.current) onClose();
  };
  useEffect(() => {
    disarm();
    void refresh();
  }, [refresh]);
  const overlay = async (summary: StrategySummary) => {
    if (overlaying) return;
    setOverlaying(true);
    onRunning(true);
    strategies.setNote({ tone: "ok", text: `${object(`「${summary.name}」`)} 돌려 지금 곡선에 겹치는 중입니다` });
    try {
      const strategy = await strategies.read(summary.id, "겹쳐 보지 못했습니다");
      if (!strategy) return;
      const response = await runBacktest({ source: strategy.source, params: [], session }, new AbortController().signal);
      if (response.kind === "invalid") {
        strategies.setNote({ tone: "error", text: `「${strategy.name}」 코드에 고칠 곳이 있어 겹치지 못했습니다` });
        return;
      }
      onPin(strategy.name, response.result, strategy.source);
      strategies.setNote({ tone: "ok", text: `${object(`「${strategy.name}」`)} 겹쳤습니다` });
      closeSelf();
    } catch (error: unknown) {
      strategies.setNote({ tone: "error", text: error instanceof Error ? error.message : "겹쳐 보지 못했습니다" });
    } finally {
      setOverlaying(false);
      onRunning(false);
    }
  };
  return (
    <DialogFrame solid panelClassName="bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(880px,calc(100vw-32px))] max-h-[88dvh]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>내 전략</h2>
        <span className="bt-muted">누르면 열립니다.</span>
        <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="bt-dialog-body">
        {unread && (
          <div className="bt-banner bt-banner-danger" role="alert">
            <span>{listFailure}</span>
            <button type="button" className="btn btn-sm" onClick={() => void refresh()}>
              다시 시도
            </button>
          </div>
        )}
        {note?.tone === "error" && !unread && (
          <p className="bt-banner bt-banner-danger" role="alert">
            {note.text}
          </p>
        )}
        {unread ? null : list === null ? (
          <Skeleton label="저장한 전략을 읽는 중" />
        ) : list.length === 0 ? (
          <EmptyState title="저장한 전략이 없습니다">지금 전략을 저장하면 여기에 쌓입니다.</EmptyState>
        ) : (
          <ul className="bt-mine" aria-label="저장한 전략">
            {list.map((summary) => {
              const curve = curveOf(summary.name);
              return (
                <li key={summary.id} data-id={summary.id} aria-current={openedId === summary.id ? "true" : undefined}>
                  <button
                    type="button"
                    className="bt-mine-open"
                    aria-label={`${summary.name} 열기`}
                    onClick={() => void strategies.open(summary.id).then((done) => done && closeSelf())}
                  >
                    <span className="bt-mine-curve">{curve && <Sparkline values={curve} />}</span>
                    <span className="bt-mine-text">
                      <b title={summary.name}>{summary.name}</b>
                      <span className="bt-muted bt-num">{openedId === summary.id ? "지금 열려 있음" : `${savedOn(summary.updatedAt)} 저장`}</span>
                      <span className="bt-num">{summary.compiles ? lastRunText(summary) : "코드에 고칠 곳이 있습니다"}</span>
                    </span>
                  </button>
                  <span className="bt-mine-actions">
                    <button type="button" className="btn btn-ghost" disabled={!summary.compiles || overlaying} onClick={() => void overlay(summary)} aria-label={`${summary.name} 겹쳐 보기`}>
                      겹쳐 보기
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={() => void strategies.duplicate(summary.id)} aria-label={`${summary.name} 복제`}>
                      복제
                    </button>
                    <button type="button" className="btn btn-danger" data-armed={armed === summary.id ? "" : undefined} onClick={() => void strategies.remove(summary)} aria-label={armed === summary.id ? `${summary.name} 정말 지우기` : `${summary.name} 지우기`}>
                      {armed === summary.id ? "한 번 더 눌러 지우기" : "지우기"}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </DialogFrame>
  );
}
