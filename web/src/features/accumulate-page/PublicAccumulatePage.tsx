import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { installedAccumulateBridge, useAccumulateWorkerStore } from "../../accumulate-engine/appBridge";
import type { AccumulateSkipReason } from "../../api/generated/AccumulateSkipReason";
import type { AccumulateCycle } from "../../api/generated/contract/AccumulateCycle";
import type { AccumulateOrderKind } from "../../api/generated/contract/AccumulateOrderKind";
import type { AccumulateRule } from "../../api/generated/contract/AccumulateRule";
import type { AccumulateRunRecord } from "../../api/generated/contract/AccumulateRunRecord";
import { ApiRequestError } from "../../api/http";
import { browserDeviceSigner } from "../../feed/ticket";
import { deleteRule, fetchLease, fetchRules, fetchRuns, newRuleId, newRuns, RULE_DAY_CHOICES, RUNS_POLL_MS, runText, saveRule, type StoredRule } from "../../public-mode/accumulate";
import { isDesktopApp } from "../../shell";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { LEASE_QUERY_KEY } from "../../vault-client/LeaseControls";
import { useSelectionStore } from "../../stores/selection";
import { ErrorState, Skeleton } from "../overlay/State";
import { openSystemSettings } from "../system-settings/open";
import { formatWon, MAX_AT_MINUTE, MIN_AMOUNT_WON, MIN_AT_MINUTE, ORDER_KIND_LABEL, parsePriceCap, parseTimeToMinute, SKIP_REASON_LABEL, WEEKDAY_LABEL, WEEKDAY_ORDER } from "./accumulateModel";

const RULES_QUERY_KEY = ["accumulate", "rules"] as const;
const RUNS_QUERY_KEY = ["accumulate", "runs"] as const;
const DAY_MS = 86_400_000;
const WEEKDAY_LABELS = WEEKDAY_ORDER.map((day) => WEEKDAY_LABEL[day]);
export const MAX_RULE_AMOUNT_WON = 100_000_000;
export const MAX_RULE_SHARES = 100_000;
const KIS_ACCOUNT = /^\d{8}-\d{2}$/;
const KIWOOM_ACCOUNT = /^\d{8,11}$/;

const minuteText = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

function cycleText(cycle: AccumulateCycle): string {
  switch (cycle.kind) {
    case "daily":
      return "매일";
    case "weekly":
      return `매주 ${WEEKDAY_LABELS.filter((_, index) => (cycle.weekdays & (1 << index)) !== 0).join("·")}`;
    case "monthly":
      return cycle.day === null ? "매월 말일" : `매월 ${cycle.day}일`;
  }
}

const basisText = (rule: AccumulateRule) => (rule.basis.kind === "amount" ? `${rule.basis.won.toLocaleString("ko-KR")}원` : `${rule.basis.shares}주`);

const dateText = (ms: number) => new Date(ms).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });

const compactDateText = (yyyymmdd: string): string =>
  yyyymmdd.length === 8 ? `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}` : yyyymmdd;

export const DESKTOP_ACCUMULATE_HELP_TEXT = "앱이 켜져 있는 동안에만 실행됩니다. 창을 닫으면 예약 매수가 멈춥니다.";

function isSkipReasonKey(value: string | undefined): value is AccumulateSkipReason {
  return value !== undefined && Object.prototype.hasOwnProperty.call(SKIP_REASON_LABEL, value);
}

function desktopRunLabel(run: AccumulateRunRecord, detailReason?: string): string {
  if (run.reply.type === "skipped" && isSkipReasonKey(detailReason)) {
    return `건너뜀 · ${SKIP_REASON_LABEL[detailReason]}`;
  }
  return runText(run.reply);
}

interface Draft {
  symbol: string;
  broker: "kiwoom" | "kis";
  account: string;
  basisKind: "amount" | "quantity";
  basisValue: string;
  cycleKind: AccumulateCycle["kind"];
  weekdays: number;
  monthDay: string;
  time: string;
  orderKind: AccumulateOrderKind;
  cap: string;
  days: number;
}

const EMPTY_DRAFT: Draft = { symbol: "", broker: "kiwoom", account: "", basisKind: "amount", basisValue: "100000", cycleKind: "daily", weekdays: 1, monthDay: "1", time: "09:30", orderKind: "limit_current", cap: "", days: RULE_DAY_CHOICES[1] };

export function ruleFromDraft(draft: Draft, id: string, nowMs: number): AccumulateRule | string {
  const symbol = draft.symbol.trim().toUpperCase();
  if (!/^[0-9A-Z]{6}$/.test(symbol)) return "종목 코드는 영문·숫자 6자리입니다";
  if (!(draft.broker === "kis" ? KIS_ACCOUNT : KIWOOM_ACCOUNT).test(draft.account)) return draft.broker === "kis" ? "한국투자 계좌는 8자리-2자리입니다" : "키움 계좌는 숫자 8~11자리입니다";
  const value = Number(draft.basisValue);
  if (draft.basisKind === "amount" && (!Number.isSafeInteger(value) || value < MIN_AMOUNT_WON || value > MAX_RULE_AMOUNT_WON)) return "회당 금액은 1,000원~1억 원입니다";
  if (draft.basisKind === "quantity" && (!Number.isSafeInteger(value) || value < 1 || value > MAX_RULE_SHARES)) return "회당 수량은 1~100,000주입니다";
  const atMinute = parseTimeToMinute(draft.time);
  if (atMinute === null || atMinute < MIN_AT_MINUTE || atMinute > MAX_AT_MINUTE) return "실행 시각은 09:05~15:15입니다";
  const parsedCap = parsePriceCap(draft.cap);
  if (!parsedCap.ok) return "상한가를 확인하세요";
  const cap = parsedCap.value;
  const cycle: AccumulateCycle = draft.cycleKind === "daily" ? { kind: "daily" } : draft.cycleKind === "weekly" ? { kind: "weekly", weekdays: draft.weekdays } : { kind: "monthly", day: draft.monthDay === "last" ? null : Number(draft.monthDay) };
  if (cycle.kind === "weekly" && cycle.weekdays === 0) return "요일을 하나 이상 고르세요";
  return {
    id,
    target: { broker: draft.broker, brokerAccount: draft.account },
    symbol,
    basis: draft.basisKind === "amount" ? { kind: "amount", won: value } : { kind: "quantity", shares: value },
    cycle,
    atMinute,
    orderKind: draft.orderKind,
    priceCapWon: cap,
    expiresAtMs: nowMs + draft.days * DAY_MS,
  };
}

function RuleForm({ onSaved }: { onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const now = Date.now();
    const rule = ruleFromDraft(draft, newRuleId(), now);
    if (typeof rule === "string") return setProblem(rule);
    setBusy(true);
    setProblem(null);
    try {
      await saveRule(signer, rule, now);
      setDraft(EMPTY_DRAFT);
      onSaved();
    } catch {
      setProblem("규칙을 서명해 저장하지 못했습니다. 기기 키가 묶였는지 확인하세요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-wrap items-end gap-3 rounded-m border border-line p-3" aria-label="모으기 규칙 추가" onSubmit={(event) => void submit(event)}>
      <label className="flex flex-col text-s">
        종목
        <input aria-label="종목 코드" value={draft.symbol} inputMode="numeric" maxLength={6} onChange={(event) => set({ symbol: event.target.value.trim() })} />
      </label>
      <label className="flex flex-col text-s">
        증권사
        <select aria-label="증권사" value={draft.broker} onChange={(event) => set({ broker: event.target.value === "kis" ? "kis" : "kiwoom" })}>
          <option value="kiwoom">키움</option>
          <option value="kis">한국투자</option>
        </select>
      </label>
      <label className="flex flex-col text-s">
        계좌
        <input aria-label="계좌 번호" value={draft.account} onChange={(event) => set({ account: event.target.value.trim() })} />
      </label>
      <label className="flex flex-col text-s">
        기준
        <select aria-label="회당 기준" value={draft.basisKind} onChange={(event) => set({ basisKind: event.target.value as Draft["basisKind"] })}>
          <option value="amount">금액(원)</option>
          <option value="quantity">수량(주)</option>
        </select>
      </label>
      <label className="flex flex-col text-s">
        회당
        <input aria-label="회당 값" value={draft.basisValue} inputMode="numeric" onChange={(event) => set({ basisValue: event.target.value.trim() })} />
      </label>
      <label className="flex flex-col text-s">
        주기
        <select aria-label="주기" value={draft.cycleKind} onChange={(event) => set({ cycleKind: event.target.value as Draft["cycleKind"] })}>
          <option value="daily">매일</option>
          <option value="weekly">매주</option>
          <option value="monthly">매월</option>
        </select>
      </label>
      {draft.cycleKind === "weekly" ? (
        <fieldset className="flex gap-1 text-s" aria-label="요일">
          {WEEKDAY_LABELS.map((label, index) => (
            <label key={label} className="flex items-center gap-0.5">
              <input type="checkbox" checked={(draft.weekdays & (1 << index)) !== 0} onChange={(event) => set({ weekdays: event.target.checked ? draft.weekdays | (1 << index) : draft.weekdays & ~(1 << index) })} />
              {label}
            </label>
          ))}
        </fieldset>
      ) : null}
      {draft.cycleKind === "monthly" ? (
        <label className="flex flex-col text-s">
          날
          <select aria-label="매월 실행일" value={draft.monthDay} onChange={(event) => set({ monthDay: event.target.value })}>
            {Array.from({ length: 28 }, (_, index) => (
              <option key={index} value={String(index + 1)}>
                {index + 1}일
              </option>
            ))}
            <option value="last">말일</option>
          </select>
        </label>
      ) : null}
      <label className="flex flex-col text-s">
        시각
        <input aria-label="실행 시각" type="time" min="09:05" max="15:15" value={draft.time} onChange={(event) => set({ time: event.target.value })} />
      </label>
      <label className="flex flex-col text-s">
        주문
        <select aria-label="주문 방식" value={draft.orderKind} onChange={(event) => set({ orderKind: event.target.value as AccumulateOrderKind })}>
          {(Object.keys(ORDER_KIND_LABEL) as AccumulateOrderKind[]).map((kind) => (
            <option key={kind} value={kind}>
              {ORDER_KIND_LABEL[kind]}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col text-s">
        상한가(선택)
        <input aria-label="상한가" value={draft.cap} inputMode="numeric" onChange={(event) => set({ cap: event.target.value.trim() })} />
      </label>
      <label className="flex flex-col text-s">
        유효
        <select aria-label="규칙 유효 기간" value={draft.days} onChange={(event) => set({ days: Number(event.target.value) })}>
          {RULE_DAY_CHOICES.map((choice) => (
            <option key={choice} value={choice}>
              {choice}일
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn-primary" disabled={busy}>
        서명해서 추가
      </button>
      {problem ? (
        <p role="alert" className="w-full text-s text-danger">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

function useRunToasts(runs: readonly AccumulateRunRecord[] | undefined) {
  const previous = useRef<readonly AccumulateRunRecord[] | null>(null);
  useEffect(() => {
    if (runs === undefined) return;
    for (const run of newRuns(previous.current, runs)) useSelectionStore.getState().showToast(`모으기 ${run.ruleId}: ${runText(run.reply)}`);
    previous.current = runs;
  }, [runs]);
}

export function PublicAccumulatePage() {
  const desktopApp = isDesktopApp();
  const queryClient = useQueryClient();
  const workerSnapshot = useAccumulateWorkerStore((state) => state.snapshot);
  const detailReasons = useAccumulateWorkerStore((state) => state.detailReasons);
  const directKeys = useKeyPresenceStore((state) => state.keys);
  const rules = useQuery({ queryKey: RULES_QUERY_KEY, queryFn: () => fetchRules(), retry: false });
  const lease = useQuery({ queryKey: LEASE_QUERY_KEY, queryFn: () => fetchLease(), retry: false, enabled: !desktopApp });
  const runs = useQuery({ queryKey: RUNS_QUERY_KEY, queryFn: () => fetchRuns(), retry: false, refetchInterval: RUNS_POLL_MS });
  useRunToasts(runs.data);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removeProblem, setRemoveProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!desktopApp) return;
    const bridge = installedAccumulateBridge();
    if (!bridge) return;
    return bridge.onRunRecorded(() => {
      void queryClient.invalidateQueries({ queryKey: RUNS_QUERY_KEY });
    });
  }, [desktopApp, queryClient]);

  const nextRunByRule = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const item of workerSnapshot?.nextRuns ?? []) map.set(item.ruleId, item.nextRunDate);
    return map;
  }, [workerSnapshot?.nextRuns]);

  const connectedAccounts = useMemo(
    () => directKeys.filter((key) => key.account !== null && !key.disabled).map((key) => ({ broker: key.broker, account: key.account!, alias: key.alias })),
    [directKeys],
  );

  const syncWorkerRules = () => {
    void queryClient.invalidateQueries({ queryKey: RULES_QUERY_KEY });
    if (desktopApp) void installedAccumulateBridge()?.refreshRules();
  };

  const remove = async (rule: StoredRule) => {
    setDeleting(rule.signed.rule.id);
    setRemoveProblem(null);
    try {
      await deleteRule(rule);
    } catch (error) {
      setRemoveProblem(error instanceof ApiRequestError && error.code === "conflict" ? "다른 기기에서 규칙이 바뀌었습니다. 새로 읽은 규칙으로 다시 삭제하세요." : "규칙을 삭제하지 못했습니다.");
    } finally {
      setDeleting(null);
      syncWorkerRules();
    }
  };

  const desktopStatusLabel = workerSnapshot?.active ? (workerSnapshot.paused ? "전체 일시정지" : "실행 대기 중") : "엔진 연결 대기";

  return (
    <div className="flex flex-col gap-4" data-testid="public-accumulate">
      {desktopApp ? (
        <section aria-label="앱 모으기 상태" data-testid="desktop-accumulate-status" className="flex flex-wrap items-center justify-between gap-3 rounded-m border border-line p-3 text-s">
          <div className="flex flex-col gap-1">
            <span role="status" className="font-semibold">
              {desktopStatusLabel}
              {workerSnapshot ? ` · 오늘 실주문 ${formatWon(workerSnapshot.todaySpentWon)}원 / 일일 한도 ${formatWon(workerSnapshot.dailyLimitWon)}원` : ""}
            </span>
            <p className="text-text-3">{DESKTOP_ACCUMULATE_HELP_TEXT}</p>
            {connectedAccounts.length > 0 ? (
              <p className="text-text-3">
                연결된 계좌: {connectedAccounts.map((item) => `${item.alias}(${item.account.slice(-2)})`).join(", ")}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {workerSnapshot ? (
              <button
                type="button"
                className="btn"
                onClick={() => installedAccumulateBridge()?.setPaused(!workerSnapshot.paused)}
              >
                {workerSnapshot.paused ? "다시 시작" : "전체 일시정지"}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={() => openSystemSettings("kiwoom")}>
              계좌 · 주문 설정
            </button>
          </div>
        </section>
      ) : (
        <section aria-label="모으기 임대 상태" className="flex flex-wrap items-center gap-3">
          <span role="status" data-testid="public-accumulate-lease">
            {lease.data ? `임대 ${dateText(lease.data.expiresAtMs)}까지 켜짐` : "임대 꺼짐 · 앱을 닫으면 모으기가 돌지 않습니다"}
          </span>
          <button type="button" className="btn" onClick={() => openSystemSettings("kiwoom")}>
            증권사 키에서 임대 켜기·끄기
          </button>
        </section>
      )}
      <RuleForm onSaved={syncWorkerRules} />
      <section aria-label="모으기 규칙">
        <h3 className="text-m font-semibold">규칙</h3>
        {removeProblem ? (
          <p role="alert" className="text-s text-danger">
            {removeProblem}
          </p>
        ) : null}
        {rules.isPending ? (
          <Skeleton label="모으기 규칙을 불러오는 중" rows={3} />
        ) : rules.isError ? (
          <ErrorState message="모으기 규칙을 불러오지 못했습니다" retry={() => void rules.refetch()} />
        ) : rules.data.length === 0 ? (
          <p className="text-s text-text-3">아직 규칙이 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {rules.data.map((stored) => {
              const rule = stored.signed.rule;
              const nextDate = nextRunByRule.get(rule.id) ?? null;
              return (
                <li key={rule.id} data-rule-id={rule.id} className="flex flex-wrap items-center gap-3 text-s">
                  <b>{rule.symbol}</b>
                  <span>{basisText(rule)}</span>
                  <span>{cycleText(rule.cycle)} {minuteText(rule.atMinute)}</span>
                  <span>{ORDER_KIND_LABEL[rule.orderKind]}</span>
                  {rule.priceCapWon !== null ? <span>상한 {rule.priceCapWon.toLocaleString("ko-KR")}원</span> : null}
                  {nextDate !== null ? <span>다음 실행 {compactDateText(nextDate)}</span> : null}
                  <span>{dateText(rule.expiresAtMs)}까지</span>
                  <button type="button" className="btn" disabled={deleting === rule.id} onClick={() => void remove(stored)}>
                    삭제
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-label="모으기 실행 기록">
        <h3 className="text-m font-semibold">실행 기록</h3>
        {(runs.data ?? []).length === 0 ? (
          <p className="text-s text-text-3">아직 실행 기록이 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-s">
            {(runs.data ?? []).map((run) => (
              <li key={`${run.ruleId}|${run.runDate}`} data-run={`${run.ruleId}|${run.runDate}`}>
                {run.runDate} · {run.ruleId} · {desktopRunLabel(run, detailReasons[`${run.ruleId}|${run.runDate}`])}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
