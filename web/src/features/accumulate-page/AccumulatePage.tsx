import { useMemo, useState } from "react";
import type { AccumulateOutcome } from "../../api/generated/AccumulateOutcome";
import type { AccumulateRule } from "../../api/generated/AccumulateRule";
import type { AccumulateRun } from "../../api/generated/AccumulateRun";
import { ApiRequestError } from "../../api/http";
import { PublicUnavailable } from "../../public-mode/PublicUnavailable";
import { usePublicMode } from "../../public-mode/serverMode";
import { useSelectionStore } from "../../stores/selection";
import { ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { openSystemSettings } from "../system-settings/open";
import { DailyLimitDialog } from "./DailyLimitDialog";
import { LiveConfirmDialog, type LiveConfirmTarget } from "./LiveConfirmDialog";
import { RuleDialog } from "./RuleDialog";
import {
  MIN_AT_MINUTE,
  ORDER_KIND_LABEL,
  OUTCOME_FILTER_ITEMS,
  OUTCOME_LABEL,
  SKIP_REASON_LABEL,
  type RuleDraft,
  accountLabel,
  canonicalAccountRef,
  computeMonthDryRunWon,
  computeReturnRate,
  draftToRuleInput,
  findAccountByRef,
  formatBasis,
  formatCycle,
  formatNextRunDateTime,
  formatNextRunDay,
  formatRunTimestamp,
  formatWon,
  hasAnyOrderReadyAccount,
  parseTimeToMinute,
  pickUpcomingRule,
  ruleToUpdateInput,
} from "./accumulateModel";
import {
  useAccumulateMutations,
  useAccumulateOverview,
  useAccumulateQuotes,
  useAccumulateRealtimeSync,
  useAccumulateRuns,
} from "./useAccumulateData";
import "./accumulatePage.css";

type PendingLiveAction =
  | { kind: "switch"; rule: AccumulateRule; target: LiveConfirmTarget }
  | { kind: "create"; draft: RuleDraft; target: LiveConfirmTarget }
  | { kind: "edit"; rule: AccumulateRule; draft: RuleDraft; target: LiveConfirmTarget };

function errorMessageOf(err: unknown, fallback: string): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error && err.message !== "") return err.message;
  return fallback;
}

function targetFromRule(rule: AccumulateRule): LiveConfirmTarget {
  return {
    code: rule.code,
    symbolName: rule.symbolName ?? rule.code,
    accountRef: rule.accountRef,
    basis: rule.basis,
    amountWon: rule.amountWon,
    quantity: rule.quantity,
    cycle: rule.cycle,
    weekdays: rule.weekdays,
    monthDay: rule.monthDay,
    atMinute: rule.atMinute,
    orderKind: rule.orderKind,
  };
}

function targetFromDraft(draft: RuleDraft): LiveConfirmTarget {
  return {
    code: draft.code,
    symbolName: draft.symbolName || draft.code,
    accountRef: draft.accountRef,
    basis: draft.basis,
    amountWon: draft.amountWon,
    quantity: draft.quantity,
    cycle: draft.cycle,
    weekdays: draft.weekdays,
    monthDay: draft.monthDay,
    atMinute: parseTimeToMinute(draft.timeText) ?? MIN_AT_MINUTE,
    orderKind: draft.orderKind,
  };
}

function formatRunDetail(run: AccumulateRun): string | null {
  const qty = run.outcome === "filled" && run.filledQuantity > 0 ? run.filledQuantity : run.quantity;
  const amount = run.outcome === "filled" && run.filledAmountWon > 0 ? run.filledAmountWon : run.amountWon;
  if (qty <= 0) return null;
  return `${formatWon(qty)}주 × ${formatWon(run.priceWon)}원 = ${formatWon(amount)}원`;
}

export function AccumulatePage() {
  const publicMode = usePublicMode();
  const showToast = useSelectionStore((s) => s.showToast);

  const [filterOutcome, setFilterOutcome] = useState<"all" | AccumulateOutcome>("all");
  const [filterRuleId, setFilterRuleId] = useState<string>("all");
  const [ruleDialog, setRuleDialog] = useState<{ open: boolean; editing: AccumulateRule | null }>({
    open: false,
    editing: null,
  });
  const [pendingLive, setPendingLive] = useState<PendingLiveAction | null>(null);
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  useAccumulateRealtimeSync(!publicMode);

  const overviewQuery = useAccumulateOverview(!publicMode);
  const runsQuery = useAccumulateRuns({ outcome: filterOutcome, ruleId: filterRuleId }, !publicMode);
  const allRunsQuery = useAccumulateRuns({ outcome: "dry_run", ruleId: "all" }, !publicMode);
  const mutations = useAccumulateMutations();

  const overview = overviewQuery.data;
  const rules = useMemo(() => overview?.rules ?? [], [overview?.rules]);
  const accounts = useMemo(() => overview?.accounts ?? [], [overview?.accounts]);
  const settings = overview?.settings ?? { paused: false, dailyLimitWon: 0 };

  const ruleCodes = useMemo(() => rules.map((rule) => rule.code), [rules]);
  const quotes = useAccumulateQuotes(ruleCodes, !publicMode && overview !== undefined);

  const runs = useMemo(
    () => runsQuery.data?.pages.flatMap((page) => page.runs) ?? [],
    [runsQuery.data?.pages],
  );
  const dryRunsForMonth = useMemo(
    () => allRunsQuery.data?.pages.flatMap((page) => page.runs) ?? [],
    [allRunsQuery.data?.pages],
  );

  const activeRules = useMemo(() => rules.filter((rule) => rule.enabled), [rules]);
  const activeLiveCount = useMemo(() => activeRules.filter((rule) => rule.mode === "live").length, [activeRules]);
  const activeDryCount = activeRules.length - activeLiveCount;
  const upcomingRule = useMemo(() => pickUpcomingRule(rules), [rules]);
  const monthDryWon = useMemo(() => computeMonthDryRunWon(dryRunsForMonth, Date.now()), [dryRunsForMonth]);
  const hasOrderReady = useMemo(() => hasAnyOrderReadyAccount(accounts), [accounts]);

  const ruleMap = useMemo(() => {
    const map = new Map<string, AccumulateRule>();
    for (const rule of rules) map.set(rule.id, rule);
    return map;
  }, [rules]);

  const openSystemAccountSettings = () => {
    setRuleDialog({ open: false, editing: null });
    setPendingLive(null);
    openSystemSettings("kiwoom");
  };

  const handleTogglePaused = async (nextPaused: boolean) => {
    try {
      await mutations.updateSettings.mutateAsync({
        paused: nextPaused,
        dailyLimitWon: settings.dailyLimitWon,
      });
      showToast(nextPaused ? "전체 일시정지: 예정 실행을 모두 멈췄습니다" : "모으기를 다시 시작했습니다");
    } catch (err) {
      showToast(errorMessageOf(err, "전체 일시정지 상태를 바꾸지 못했습니다"), { tone: "error" });
    }
  };

  const handleSaveDailyLimit = async (dailyLimitWon: number) => {
    setDialogError(null);
    try {
      await mutations.updateSettings.mutateAsync({
        paused: settings.paused,
        dailyLimitWon,
      });
      setLimitDialogOpen(false);
      showToast(`일일 최대 매수 한도를 ${formatWon(dailyLimitWon)}원으로 저장했습니다`);
    } catch (err) {
      setDialogError(errorMessageOf(err, "일일 한도를 저장하지 못했습니다"));
    }
  };

  const handleToggleRuleEnabled = async (rule: AccumulateRule) => {
    try {
      await mutations.updateRule.mutateAsync({
        id: rule.id,
        input: ruleToUpdateInput(rule, {
          enabled: !rule.enabled,
          accountRef: canonicalAccountRef(accounts, rule.accountRef),
        }),
      });
    } catch (err) {
      showToast(errorMessageOf(err, "규칙 상태를 바꾸지 못했습니다"), { tone: "error" });
    }
  };

  const handleDryRun = async (rule: AccumulateRule) => {
    try {
      const run = await mutations.dryRun.mutateAsync(rule.id);
      if (run.outcome === "skipped") {
        const reasonText = run.reason ? SKIP_REASON_LABEL[run.reason] : "조건 미충족";
        showToast(`모의 결과: 스킵 (${reasonText})`);
      } else {
        showToast(`모의 결과: ${formatWon(run.quantity)}주 × ${formatWon(run.priceWon)}원 = ${formatWon(run.amountWon)}원`);
      }
    } catch (err) {
      showToast(errorMessageOf(err, "모의 실행을 완료하지 못했습니다"), { tone: "error" });
    }
  };

  const handleClickRuleMode = async (rule: AccumulateRule) => {
    if (rule.mode === "live") {
      try {
        await mutations.setMode.mutateAsync({
          id: rule.id,
          input: { mode: "dry_run", confirmLive: false },
        });
        showToast("모의 실행으로 바꿨습니다. 더는 주문을 내지 않습니다");
      } catch (err) {
        showToast(errorMessageOf(err, "실행 모드를 바꾸지 못했습니다"), { tone: "error" });
      }
      return;
    }
    setDialogError(null);
    setPendingLive({ kind: "switch", rule, target: targetFromRule(rule) });
  };

  const handleRuleFormSubmit = async (rawDraft: RuleDraft) => {
    setDialogError(null);
    const draft: RuleDraft = { ...rawDraft, accountRef: canonicalAccountRef(accounts, rawDraft.accountRef) };
    const editing = ruleDialog.editing;
    const needsLiveConfirm = draft.mode === "live" && !(editing !== null && editing.mode === "live");
    if (needsLiveConfirm) {
      setRuleDialog({ open: false, editing: null });
      if (editing === null) {
        setPendingLive({ kind: "create", draft, target: targetFromDraft(draft) });
      } else {
        setPendingLive({ kind: "edit", rule: editing, draft, target: targetFromDraft(draft) });
      }
      return;
    }

    try {
      if (editing === null) {
        await mutations.createRule.mutateAsync(
          draftToRuleInput(draft, { includeMode: true, confirmLive: false }),
        );
        showToast("새 규칙을 만들었습니다 (모의 실행)");
      } else {
        await mutations.updateRule.mutateAsync({
          id: editing.id,
          input: draftToRuleInput(draft, { includeMode: false, confirmLive: false }),
        });
        if (editing.mode === "live" && draft.mode === "dry_run") {
          await mutations.setMode.mutateAsync({
            id: editing.id,
            input: { mode: "dry_run", confirmLive: false },
          });
        }
        showToast("규칙을 저장했습니다");
      }
      setRuleDialog({ open: false, editing: null });
    } catch (err) {
      setDialogError(errorMessageOf(err, "규칙을 저장하지 못했습니다"));
    }
  };

  const handleConfirmLive = async () => {
    if (pendingLive === null) return;
    setDialogError(null);
    try {
      if (pendingLive.kind === "switch") {
        const canonical = canonicalAccountRef(accounts, pendingLive.rule.accountRef);
        if (canonical !== pendingLive.rule.accountRef) {
          await mutations.updateRule.mutateAsync({
            id: pendingLive.rule.id,
            input: ruleToUpdateInput(pendingLive.rule, { accountRef: canonical }),
          });
        }
        await mutations.setMode.mutateAsync({
          id: pendingLive.rule.id,
          input: { mode: "live", confirmLive: true },
        });
        showToast(`${pendingLive.target.symbolName} 규칙을 실주문으로 바꿨습니다`);
      } else if (pendingLive.kind === "create") {
        const normalizedDraft: RuleDraft = {
          ...pendingLive.draft,
          accountRef: canonicalAccountRef(accounts, pendingLive.draft.accountRef),
        };
        await mutations.createRule.mutateAsync(
          draftToRuleInput(normalizedDraft, { includeMode: true, confirmLive: true }),
        );
        showToast("새 규칙을 만들었습니다 (실주문)");
      } else {
        const normalizedDraft: RuleDraft = {
          ...pendingLive.draft,
          accountRef: canonicalAccountRef(accounts, pendingLive.draft.accountRef),
        };
        await mutations.updateRule.mutateAsync({
          id: pendingLive.rule.id,
          input: draftToRuleInput(normalizedDraft, { includeMode: false, confirmLive: false }),
        });
        await mutations.setMode.mutateAsync({
          id: pendingLive.rule.id,
          input: { mode: "live", confirmLive: true },
        });
        showToast(`${pendingLive.target.symbolName} 규칙을 저장하고 실주문으로 바꿨습니다`);
      }
      setPendingLive(null);
    } catch (err) {
      setDialogError(errorMessageOf(err, "실주문으로 전환하지 못했습니다"));
    }
  };

  const handleCancelLive = () => {
    setDialogError(null);
    setPendingLive(null);
  };

  const handleDeleteRule = async (rule: AccumulateRule) => {
    setDialogError(null);
    try {
      await mutations.deleteRule.mutateAsync(rule.id);
      setRuleDialog({ open: false, editing: null });
      if (filterRuleId === rule.id) setFilterRuleId("all");
      showToast("규칙을 삭제했습니다. 실행 이력은 남습니다");
    } catch (err) {
      setDialogError(errorMessageOf(err, "규칙을 삭제하지 못했습니다"));
    }
  };

  const busy =
    mutations.createRule.isPending ||
    mutations.updateRule.isPending ||
    mutations.deleteRule.isPending ||
    mutations.setMode.isPending ||
    mutations.updateSettings.isPending;

  return (
    <PageFrame title="주식 모으기" hideLinkColorPicker>
      <div className="acc-page" data-testid="accumulate-page">
        {publicMode ? (
          <PublicUnavailable />
        ) : overviewQuery.isPending ? (
          <Skeleton label="주식 모으기 데이터를 불러오는 중" rows={6} />
        ) : overviewQuery.isError || overview === undefined ? (
          <ErrorState
            message="주식 모으기 데이터를 불러오지 못했습니다"
            retry={() => {
              void overviewQuery.refetch();
              void runsQuery.refetch();
            }}
          />
        ) : (
          <>
            <div className="acc-intro">
              <p>정한 날, 정한 만큼 서버가 대신 삽니다. 브라우저를 꺼도 실행되며, 데스크톱 앱을 닫아 개인 엔진이 꺼진 동안에는 돌지 않습니다.</p>
            </div>

            {settings.paused && (
              <div className="acc-banner acc-banner-danger" role="status">
                <span>전체 일시정지 중입니다. 예정된 모으기 실행이 모두 스킵됩니다.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={mutations.updateSettings.isPending}
                  onClick={() => void handleTogglePaused(false)}
                >
                  다시 시작
                </button>
              </div>
            )}

            {!hasOrderReady && (
              <div className="acc-banner acc-banner-warning" role="status">
                <span>
                  {accounts.length === 0
                    ? "연결된 계좌가 없어 모의 실행만 준비할 수 있습니다. 시스템 설정에서 계좌를 연결하세요."
                    : "주문 사용이 켜진 계좌가 없어 실주문 전환이 막혀 있습니다. 시스템 설정에서 주문 사용을 켜세요."}
                </span>
                <button type="button" className="btn btn-sm" onClick={openSystemAccountSettings}>
                  시스템 설정 열기
                </button>
              </div>
            )}

            <dl className="acc-kpis">
              <div className="acc-kpi">
                <dt>활성 규칙</dt>
                <dd className="acc-num">
                  {activeRules.length}
                  <span className="acc-mute"> / {rules.length}</span>
                </dd>
                <small>실주문 {activeLiveCount} · 모의 {activeDryCount}</small>
              </div>

              <div className="acc-kpi">
                <dt>이번 달 매수액</dt>
                <dd className="acc-num">{formatWon(overview.monthFilledWon)}원</dd>
                <small>모의 실행 {formatWon(monthDryWon)}원 별도</small>
              </div>

              <div className="acc-kpi">
                <dt>다음 실행 예정</dt>
                <dd>{formatNextRunDateTime(upcomingRule?.nextRunAt ?? null, settings.paused)}</dd>
                <small>
                  {settings.paused
                    ? "예정 실행이 모두 스킵됩니다"
                    : upcomingRule
                      ? `${upcomingRule.symbolName ?? upcomingRule.code} · ${formatBasis(upcomingRule)}`
                      : "켜진 규칙이 없습니다"}
                </small>
              </div>

              <div className="acc-kpi">
                <dt>오늘 매수 / 일일 한도</dt>
                <dd className="acc-num">
                  {formatWon(overview.todaySpentWon)}
                  <span className="acc-mute"> / {formatWon(settings.dailyLimitWon)}원</span>
                </dd>
                <small>
                  <button
                    type="button"
                    className="acc-linkish"
                    onClick={() => {
                      setDialogError(null);
                      setLimitDialogOpen(true);
                    }}
                  >
                    한도 바꾸기
                  </button>
                </small>
              </div>

              <div className="acc-kpi-actions">
                <button
                  type="button"
                  className="acc-kill"
                  aria-pressed={settings.paused}
                  disabled={mutations.updateSettings.isPending}
                  onClick={() => void handleTogglePaused(!settings.paused)}
                >
                  <span className="acc-kill-dot" aria-hidden="true" />
                  <span>{settings.paused ? "전체 일시정지 중" : "전체 일시정지"}</span>
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setDialogError(null);
                    setRuleDialog({ open: true, editing: null });
                  }}
                >
                  + 새 규칙
                </button>
              </div>
            </dl>

            <div className="acc-cols">
              <section className="acc-panel" aria-labelledby="acc-rules-heading">
                <h2 id="acc-rules-heading" className="acc-panel-title">
                  <span>모으기 규칙</span>
                  <span className="acc-count">{rules.length}개</span>
                </h2>
                {rules.length === 0 ? (
                  <div className="acc-empty">
                    아직 모으기 규칙이 없습니다. <strong>+ 새 규칙</strong>으로 첫 규칙을 만들어 보세요. 새 규칙은 모의 실행으로 시작합니다.
                  </div>
                ) : (
                  <div className="acc-rules">
                    {rules.map((rule) => {
                      const displayName = rule.symbolName ?? rule.code;
                      const currentPrice = quotes.get(rule.code) ?? null;
                      const { avgWon, returnPct } = computeReturnRate(rule.totalQuantity, rule.totalCostWon, currentPrice);
                      const account = findAccountByRef(accounts, rule.accountRef);
                      const accountText = account ? accountLabel(account) : rule.accountRef;
                      const returnClass =
                        returnPct === null
                          ? ""
                          : returnPct > 0
                            ? " acc-up"
                            : returnPct < 0
                              ? " acc-down"
                              : "";
                      return (
                        <article key={rule.id} className="acc-rule" data-rule-id={rule.id} data-on={String(rule.enabled)}>
                          <div className="acc-rule-id">
                            <div className="acc-rule-name">
                              <span>{displayName}</span>
                              <button
                                type="button"
                                className={`acc-badge ${rule.mode === "live" ? "acc-badge-live" : "acc-badge-dry"}`}
                                title="눌러서 실행 모드 바꾸기"
                                aria-label={`${displayName} 실행 모드: ${rule.mode === "live" ? "실주문" : "모의 실행"}`}
                                disabled={mutations.setMode.isPending}
                                onClick={() => void handleClickRuleMode(rule)}
                              >
                                {rule.mode === "live" ? "실주문" : "모의"}
                              </button>
                            </div>
                            <div className="acc-rule-sub">
                              {formatCycle(rule)} · {formatBasis(rule)} · {ORDER_KIND_LABEL[rule.orderKind]}
                              {rule.priceCapWon !== null ? ` · ${formatWon(rule.priceCapWon)}원 이하` : ""}
                            </div>
                            <div className="acc-rule-sub">
                              {accountText} · 다음 {formatNextRunDay(rule.nextRunAt, rule.enabled, settings.paused)}
                            </div>
                          </div>

                          <dl className="acc-stats">
                            <div>
                              <dt>누적 수량</dt>
                              <dd className="acc-num">{formatWon(rule.totalQuantity)}주</dd>
                            </div>
                            <div>
                              <dt>평단</dt>
                              <dd className="acc-num">{avgWon !== null ? `${formatWon(avgWon)}원` : "—"}</dd>
                            </div>
                            <div>
                              <dt>수익률</dt>
                              <dd className={`acc-num${returnClass}`}>
                                {returnPct !== null ? `${returnPct > 0 ? "+" : ""}${returnPct.toFixed(2)}%` : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>이월 잔여금</dt>
                              <dd className="acc-num">
                                {rule.basis === "amount" && rule.carryEnabled ? `${formatWon(rule.carryWon)}원` : "—"}
                              </dd>
                            </div>
                          </dl>

                          <div className="acc-rule-act">
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={mutations.dryRun.isPending}
                              onClick={() => void handleDryRun(rule)}
                            >
                              지금 1회 모의 실행
                            </button>
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              onClick={() => {
                                setDialogError(null);
                                setRuleDialog({ open: true, editing: rule });
                              }}
                            >
                              편집
                            </button>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={rule.enabled}
                              aria-label={`${displayName} 규칙 켜기`}
                              className="ui-switch acc-switch-btn"
                              disabled={mutations.updateRule.isPending}
                              onClick={() => void handleToggleRuleEnabled(rule)}
                            >
                              <span className="ui-switch-track"><span /></span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="acc-panel" aria-labelledby="acc-runs-heading">
                <h2 id="acc-runs-heading" className="acc-panel-title">
                  <span>모으기 실행</span>
                  <span className="acc-count">{runs.length}건</span>
                </h2>

                <div className="acc-filters">
                  {OUTCOME_FILTER_ITEMS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className="acc-chip"
                      aria-pressed={filterOutcome === item.value}
                      onClick={() => setFilterOutcome(item.value)}
                    >
                      {item.label}
                    </button>
                  ))}
                  <select
                    aria-label="규칙으로 거르기"
                    value={filterRuleId}
                    onChange={(e) => setFilterRuleId(e.target.value)}
                    className="acc-select"
                  >
                    <option value="all">모든 규칙</option>
                    {rules.map((rule) => (
                      <option key={rule.id} value={rule.id}>
                        {rule.symbolName ?? rule.code} · {formatCycle(rule)}
                      </option>
                    ))}
                  </select>
                </div>

                {runsQuery.isPending ? (
                  <Skeleton label="실행 이력을 불러오는 중" rows={4} />
                ) : runsQuery.isError ? (
                  <ErrorState message="실행 이력을 불러오지 못했습니다" retry={() => void runsQuery.refetch()} />
                ) : runs.length === 0 ? (
                  <div className="acc-empty">조건에 맞는 실행 이력이 없습니다.</div>
                ) : (
                  <>
                    <ol className="acc-timeline" aria-label="실행 이력">
                      {runs.map((run) => {
                        const matchedRule = ruleMap.get(run.ruleId);
                        const name = run.symbolName ?? matchedRule?.symbolName ?? run.code;
                        const detail = formatRunDetail(run);
                        return (
                          <li key={run.id} className="acc-timeline-item">
                            <span className="acc-tl-dot" data-outcome={run.outcome} aria-hidden="true" />
                            <div>
                              <div className="acc-tl-top">
                                <span className="acc-tl-kind" data-outcome={run.outcome}>
                                  {OUTCOME_LABEL[run.outcome]}
                                  {run.trigger === "manual" ? "·수동" : ""}
                                </span>
                                <strong>{name}</strong>
                                <time className="acc-num">{formatRunTimestamp(run.createdAt)}</time>
                              </div>
                              {detail !== null && <div className="acc-tl-body acc-num">{detail}</div>}
                              {run.reason !== null && (
                                <div className="acc-tl-reason">사유: {SKIP_REASON_LABEL[run.reason]}</div>
                              )}
                              {run.notified && <div className="acc-tl-tg">텔레그램 알림 보냄</div>}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                    {runsQuery.hasNextPage && (
                      <div className="acc-more-wrap">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={runsQuery.isFetchingNextPage}
                          onClick={() => void runsQuery.fetchNextPage()}
                        >
                          {runsQuery.isFetchingNextPage ? "불러오는 중..." : "이전 이력 더 보기"}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </section>
            </div>
          </>
        )}
      </div>

      {ruleDialog.open && (
        <RuleDialog
          editing={ruleDialog.editing}
          accounts={accounts}
          busy={busy}
          error={dialogError}
          onSubmit={(draft) => void handleRuleFormSubmit(draft)}
          onDelete={ruleDialog.editing ? (rule) => void handleDeleteRule(rule) : undefined}
          onClose={() => {
            setDialogError(null);
            setRuleDialog({ open: false, editing: null });
          }}
          onOpenSystemSettings={openSystemAccountSettings}
        />
      )}

      {pendingLive !== null && (
        <LiveConfirmDialog
          target={pendingLive.target}
          accounts={accounts}
          dailyLimitWon={settings.dailyLimitWon}
          busy={busy}
          error={dialogError}
          onConfirm={() => void handleConfirmLive()}
          onCancel={handleCancelLive}
          onOpenSystemSettings={openSystemAccountSettings}
        />
      )}

      {limitDialogOpen && (
        <DailyLimitDialog
          currentLimitWon={settings.dailyLimitWon}
          busy={mutations.updateSettings.isPending}
          error={dialogError}
          onSave={(limit) => void handleSaveDailyLimit(limit)}
          onClose={() => {
            setDialogError(null);
            setLimitDialogOpen(false);
          }}
        />
      )}
    </PageFrame>
  );
}
