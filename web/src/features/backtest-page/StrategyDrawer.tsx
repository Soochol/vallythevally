import { useEffect, useRef, useState, type RefObject } from "react";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { StrategySummary } from "../../api/generated/StrategySummary";
import { ApiRequestError } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { runBacktest } from "../../api/backtest";
import { deleteStrategy, fetchStrategies, fetchStrategy, saveStrategy } from "../../api/strategies";
import { copyName, nameOf, newId, nextRevision, readOpened, runOf, writeOpened, type Opened } from "./drawer";

interface Props {
  source: string;
  result: BacktestResult | null;
  onOpen: (source: string) => void;
  onPin: (name: string, result: BacktestResult, source: string) => void;
  onRunning: (running: boolean) => void;
  saver: RefObject<(() => void) | null>;
}

const reasonOf = (error: unknown, fallback: string) => (error instanceof ApiRequestError ? error.message : fallback);

const percent = (value: number | null) => (value === null || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(1)}%`);

function savedLabel(summary: StrategySummary): string {
  const run = summary.lastRun;
  return run ? `연 ${percent(run.cagr)} · 낙폭 ${percent(-run.maxDrawdown)} · 거래 ${run.trades.toLocaleString("ko-KR")}건` : "실행 기록 없음";
}

export function StrategyDrawer({ source, result, onOpen, onPin, onRunning, saver }: Props) {
  const [pinSession] = useState(newId);
  const [opened, setOpened] = useState<Opened | null>(readOpened);
  const [list, setList] = useState<StrategySummary[] | null>(null);
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [pinning, setPinning] = useState(false);
  const readAbortRef = useRef<AbortController | null>(null);
  const readSignal = () => {
    readAbortRef.current ??= new AbortController();
    return readAbortRef.current.signal;
  };
  useEffect(() => () => {
    readAbortRef.current?.abort();
    readAbortRef.current = null;
  }, []);
  const remember = (next: Opened | null) => {
    setOpened(next);
    writeOpened(next);
  };
  const refresh = () => {
    const signal = readSignal();
    return withReadRetry((s) => fetchStrategies(s), signal)
      .then((items) => {
        if (!signal.aborted) setList(items);
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "저장한 전략을 읽지 못했습니다") });
      });
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    const id = opened?.id ?? newId();
    const name = nameOf(source);
    try {
      const saved = await saveStrategy({ id, name, source, lastRun: result ? runOf(result, Math.floor(Date.now() / 1000)) : null, revision: nextRevision(opened?.revision ?? 0) });
      remember({ id: saved.id, revision: saved.revision, source });
      setNote({ tone: "ok", text: `「${saved.name}」을 저장했습니다` });
      if (listing) void refresh();
    } catch (error: unknown) {
      setNote({ tone: "error", text: reasonOf(error, "저장하지 못했습니다") });
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    saver.current = () => void save();
    return () => {
      saver.current = null;
    };
  });
  const toggleList = () => {
    const next = !listing;
    setListing(next);
    setArmed(null);
    if (next) void refresh();
  };
  const open = async (id: string) => {
    const signal = readSignal();
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(id, s), signal);
      if (signal.aborted) return;
      onOpen(strategy.source);
      remember({ id: strategy.id, revision: strategy.revision, source: strategy.source });
      setNote({ tone: "ok", text: `「${strategy.name}」을 열었습니다` });
      setListing(false);
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "전략을 열지 못했습니다") });
    }
  };
  const duplicate = async (id: string) => {
    const signal = readSignal();
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(id, s), signal);
      if (signal.aborted) return;
      const copy = await saveStrategy({ id: newId(), name: copyName(strategy.name), source: strategy.source, lastRun: strategy.lastRun, revision: nextRevision(0) });
      setNote({ tone: "ok", text: `「${copy.name}」을 만들었습니다` });
      void refresh();
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "복제하지 못했습니다") });
    }
  };
  const pin = async (summary: StrategySummary) => {
    if (pinning) return;
    const signal = readSignal();
    setNote({ tone: "ok", text: `「${summary.name}」을 돌려 A로 고정하는 중…` });
    setPinning(true);
    onRunning(true);
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(summary.id, s), signal);
      if (signal.aborted) return;
      const response = await runBacktest({ source: strategy.source, params: [], session: pinSession }, new AbortController().signal);
      if (response.kind === "invalid") {
        setNote({ tone: "error", text: `「${strategy.name}」 코드에 오류가 있어 A로 고정하지 못했습니다` });
        return;
      }
      onPin(strategy.name, response.result, strategy.source);
      setNote({ tone: "ok", text: `「${strategy.name}」을 A로 고정했습니다` });
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "A로 고정하지 못했습니다") });
    } finally {
      if (!signal.aborted) {
        setPinning(false);
        onRunning(false);
      }
    }
  };
  const remove = async (summary: StrategySummary) => {
    if (armed !== summary.id) {
      setArmed(summary.id);
      return;
    }
    setArmed(null);
    try {
      await deleteStrategy(summary.id);
      if (opened?.id === summary.id) remember(null);
      setNote({ tone: "ok", text: `「${summary.name}」을 지웠습니다` });
      void refresh();
    } catch (error: unknown) {
      setNote({ tone: "error", text: reasonOf(error, "지우지 못했습니다") });
    }
  };
  const state = opened === null ? "저장하지 않은 전략" : opened.source === source ? "저장됨" : "저장하지 않은 변경 있음";
  return (
    <section className="bt-drawer" aria-label="전략 서랍">
      <div className="bt-drawer-head">
        <span className="bt-drawer-state" aria-label="저장 상태" data-saved={opened !== null && opened.source === source ? "" : undefined}>
          {nameOf(source)} · {state}
        </span>
        <div className="bt-drawer-row">
          <button type="button" className="bt-tool" disabled={busy} onClick={() => void save()} title="저장 (Ctrl+S)">
            저장
          </button>
          <button type="button" className="bt-tool" aria-expanded={listing} onClick={toggleList}>
            불러오기
          </button>
        </div>
      </div>
      {note && (
        <p className={note.tone === "ok" ? "bt-drawer-note" : "bt-banner bt-banner-danger"} role={note.tone === "ok" ? "status" : "alert"}>
          {note.text}
        </p>
      )}
      {listing && (
        <div className="bt-drawer-list" role="region" aria-label="저장한 전략">
          {list === null ? (
            <p className="bt-drawer-empty">읽는 중…</p>
          ) : list.length === 0 ? (
            <p className="bt-drawer-empty">저장한 전략이 없습니다</p>
          ) : (
            <ul>
              {list.map((summary) => (
                <li key={summary.id} data-id={summary.id} aria-current={opened?.id === summary.id ? "true" : undefined}>
                  <div className="bt-drawer-item">
                    <b>{summary.name}</b>
                    {!summary.compiles && <span className="bt-drawer-error">오류 있음</span>}
                    <span className="bt-drawer-meta bt-num">{savedLabel(summary)}</span>
                  </div>
                  <div className="bt-drawer-actions">
                    <button type="button" className="bt-tool" onClick={() => void open(summary.id)} aria-label={`${summary.name} 열기`}>
                      열기
                    </button>
                    <button type="button" className="bt-tool" disabled={!summary.compiles || pinning} onClick={() => void pin(summary)} aria-label={`${summary.name} A로 고정`}>
                      A
                    </button>
                    <button type="button" className="bt-tool" onClick={() => void duplicate(summary.id)} aria-label={`${summary.name} 복제`}>
                      복제
                    </button>
                    <button type="button" className="bt-tool" data-armed={armed === summary.id ? "" : undefined} onClick={() => void remove(summary)} aria-label={armed === summary.id ? `${summary.name} 정말 지우기` : `${summary.name} 지우기`}>
                      {armed === summary.id ? "한 번 더 눌러 지우기" : "지우기"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
