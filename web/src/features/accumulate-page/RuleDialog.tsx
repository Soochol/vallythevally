import { useId, useMemo, useState } from "react";
import type { AccumulateOrderKind } from "../../api/generated/AccumulateOrderKind";
import type { AccumulateRule } from "../../api/generated/AccumulateRule";
import type { AccumulateWeekday } from "../../api/generated/AccumulateWeekday";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import { useSymbolSearch } from "../../api/queries";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { accountCapabilities } from "../order/orderApi";
import {
  ORDER_KIND_LABEL,
  UNSUPPORTED_ORDER_KIND_HINT,
  WEEKDAY_LABEL,
  WEEKDAY_ORDER,
  type RuleDraft,
  accountLabel,
  accountValueOf,
  buildRulePreview,
  canonicalAccountRef,
  createEmptyDraft,
  draftFromRule,
  findAccountByRef,
  formatWon,
  isAccountOrderReady,
  orderKindChoices,
  orderKindSupported,
  settleOrderKind,
  sortWeekdays,
  validateRuleDraft,
} from "./accumulateModel";
import { useAccumulateQuotes } from "./useAccumulateData";

interface RuleDialogProps {
  editing: AccumulateRule | null;
  accounts: readonly OrdersAccount[];
  busy: boolean;
  error: string | null;
  onSubmit(draft: RuleDraft): void;
  onDelete?: (rule: AccumulateRule) => void;
  onClose(): void;
  onOpenSystemSettings(): void;
}

const MONTH_DAYS = Array.from({ length: 28 }, (_, index) => index + 1);

export function RuleDialog({
  editing,
  accounts,
  busy,
  error,
  onSubmit,
  onDelete,
  onClose,
  onOpenSystemSettings,
}: RuleDialogProps) {
  const titleId = useId();
  const symbolId = useId();
  const accountId = useId();
  const orderId = useId();
  const capId = useId();

  const [draft, setDraft] = useState<RuleDraft>(() =>
    editing ? draftFromRule(editing, accounts) : createEmptyDraft(accounts),
  );
  const [symbolQuery, setSymbolQuery] = useState("");
  const [searchingSymbol, setSearchingSymbol] = useState(() => editing === null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [kindNotice, setKindNotice] = useState<string | null>(null);

  const normalizedQuery = symbolQuery.trim();
  const searchQuery = useSymbolSearch(normalizedQuery);
  const searchRows = useMemo(
    () => (searchQuery.data?.rows ?? []).filter((row) => row.kind !== "index").slice(0, 8),
    [searchQuery.data?.rows],
  );

  const quoteCodes = useMemo(() => (draft.code ? [draft.code] : []), [draft.code]);
  const quotes = useAccumulateQuotes(quoteCodes, true);
  const currentPriceWon = draft.code ? (quotes.get(draft.code) ?? null) : null;

  const selectedAccount = findAccountByRef(accounts, draft.accountRef);
  const selectedAccountReady = isAccountOrderReady(selectedAccount);
  const capabilities = accountCapabilities(selectedAccount?.accountRef ?? null, selectedAccount?.broker ?? "kiwoom");
  const wasLive = editing !== null && editing.mode === "live";

  const toggleWeekday = (day: AccumulateWeekday) => {
    setDraft((prev) => {
      const next = prev.weekdays.includes(day)
        ? prev.weekdays.filter((item) => item !== day)
        : sortWeekdays([...prev.weekdays, day]);
      return { ...prev, weekdays: next };
    });
  };

  const handleAccountChange = (accountRef: string) => {
    const next = findAccountByRef(accounts, accountRef);
    const settled = next === undefined ? null : settleOrderKind(accountCapabilities(next.accountRef, next.broker), draft.orderKind, next.broker);
    setDraft((prev) => ({ ...prev, accountRef, orderKind: settled?.kind ?? prev.orderKind }));
    setKindNotice(settled?.notice ?? null);
  };

  const handleSelectSymbol = (code: string, name: string) => {
    setDraft((prev) => ({ ...prev, code, symbolName: name }));
    setSymbolQuery("");
    setSearchingSymbol(false);
    setValidationError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedDraft: RuleDraft = { ...draft, accountRef: canonicalAccountRef(accounts, draft.accountRef) };
    const err = validateRuleDraft(normalizedDraft);
    if (err !== null) {
      setValidationError(err);
      return;
    }
    if (normalizedDraft.mode === "live" && !wasLive && !selectedAccountReady) {
      setValidationError("주문 사용이 꺼진 계좌에서는 실주문으로 저장할 수 없습니다. 모의 실행으로 저장하거나 시스템 설정에서 주문 사용을 켜세요.");
      return;
    }
    setValidationError(null);
    onSubmit(normalizedDraft);
  };

  const shownError = validationError ?? error;
  const modeHint =
    draft.mode === "dry_run"
      ? "주문을 내지 않고 결과만 기록합니다. 새 규칙의 기본값입니다."
      : wasLive
        ? "실제 매수 주문을 냅니다."
        : selectedAccountReady
          ? "저장할 때 한 번 더 확인합니다."
          : "주문 사용이 꺼진 계좌에서는 실주문으로 전환할 수 없습니다.";

  return (
    <DialogFrame
      solid
      labelledBy={titleId}
      width="w-[min(560px,calc(100vw-24px))]"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="ui-dialog-head">
          <h2 id={titleId} className="min-w-0 flex-1 truncate">
            {editing ? "모으기 규칙 편집" : "새 모으기 규칙"}
          </h2>
          <button type="button" className="icon-btn flex-none" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="acc-dlg-body">
          <div className="acc-field">
            <label htmlFor={symbolId} className="acc-field-label">종목</label>
            <div className="acc-symbol-box">
              {!searchingSymbol && draft.code !== "" ? (
                <div className="acc-symbol-picked">
                  <span>
                    <strong>{draft.symbolName || draft.code}</strong>
                    <span className="acc-num acc-mute"> ({draft.code})</span>
                    {currentPriceWon !== null && (
                      <span className="acc-num acc-mute"> · {formatWon(currentPriceWon)}원</span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setSearchingSymbol(true);
                      setSymbolQuery("");
                    }}
                  >
                    변경
                  </button>
                </div>
              ) : (
                <>
                  <input
                    id={symbolId}
                    type="text"
                    role="combobox"
                    aria-label="종목 검색"
                    aria-expanded={searchRows.length > 0}
                    autoComplete="off"
                    value={symbolQuery}
                    onChange={(e) => setSymbolQuery(e.target.value)}
                    placeholder="종목명 또는 6자리 코드 (예: 삼성전자, 005930)"
                    className="acc-input acc-input-full"
                  />
                  {normalizedQuery !== "" && searchRows.length > 0 && (
                    <ul role="listbox" aria-label="종목 검색 결과" className="acc-symbol-list">
                      {searchRows.map((row) => (
                        <li key={row.code} role="option" aria-selected={draft.code === row.code}>
                          <button
                            type="button"
                            className="acc-symbol-option"
                            onClick={() => handleSelectSymbol(row.code, row.name)}
                          >
                            <span>{row.name}</span>
                            <span className="acc-num acc-mute">{row.code}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {normalizedQuery !== "" && !searchQuery.isFetching && searchRows.length === 0 && (
                    <p className="m-0 mt-1 text-xs text-text-3">일치하는 국내 주식·ETF가 없습니다</p>
                  )}
                </>
              )}
            </div>
            <span className="acc-field-hint">국내 주식·ETF, KRX 정규장</span>
          </div>

          {accounts.length > 1 && (
            <div className="acc-field">
              <label htmlFor={accountId} className="acc-field-label">실행 계좌</label>
              <select
                id={accountId}
                value={draft.accountRef}
                onChange={(e) => handleAccountChange(e.target.value)}
                className="acc-select"
              >
                {accounts.map((account) => {
                  const value = accountValueOf(account);
                  const suffix = isAccountOrderReady(account) ? "" : " (주문 사용 꺼짐)";
                  return (
                    <option key={account.keyId} value={value}>
                      {accountLabel(account)}{suffix}
                    </option>
                  );
                })}
              </select>
              <span className="acc-field-hint">계좌가 하나면 자동으로 고릅니다</span>
            </div>
          )}

          {accounts.length === 0 && (
            <div className="acc-banner acc-banner-warning" role="status">
              <span>연결된 증권사 계좌가 없습니다.</span>
              <button type="button" className="btn btn-sm" onClick={onOpenSystemSettings}>
                시스템 설정 열기
              </button>
            </div>
          )}

          <div className="acc-field">
            <span className="acc-field-label">매수 기준</span>
            <div className="acc-field-control">
              <div className="acc-seg" role="group" aria-label="매수 기준">
                <button
                  type="button"
                  aria-pressed={draft.basis === "amount"}
                  onClick={() => setDraft((prev) => ({ ...prev, basis: "amount" }))}
                >
                  정액(원)
                </button>
                <button
                  type="button"
                  aria-pressed={draft.basis === "quantity"}
                  onClick={() => setDraft((prev) => ({ ...prev, basis: "quantity" }))}
                >
                  정량(주)
                </button>
              </div>
              {draft.basis === "amount" ? (
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  aria-label="회차당 금액(원)"
                  value={Number.isFinite(draft.amountWon) ? draft.amountWon : ""}
                  onChange={(e) => setDraft((prev) => ({ ...prev, amountWon: Number(e.target.value) }))}
                  className="acc-input acc-input-num acc-num"
                />
              ) : (
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="회차당 수량(주)"
                  value={Number.isFinite(draft.quantity) ? draft.quantity : ""}
                  onChange={(e) => setDraft((prev) => ({ ...prev, quantity: Number(e.target.value) }))}
                  className="acc-input acc-input-num acc-num"
                />
              )}
              <span className="text-s text-text-2">{draft.basis === "amount" ? "원" : "주"}</span>
            </div>
            {draft.basis === "amount" && (
              <div className="acc-field-hint">
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.carryEnabled}
                  aria-label="잔여금 다음 회차 이월"
                  className="ui-switch acc-switch-btn"
                  data-size="sm"
                  onClick={() => setDraft((prev) => ({ ...prev, carryEnabled: !prev.carryEnabled }))}
                >
                  <span className="ui-switch-track"><span /></span>
                  <span>1주 미만 예산·잔여금을 다음 회차로 이월</span>
                </button>
              </div>
            )}
          </div>

          <div className="acc-field">
            <span className="acc-field-label">주기</span>
            <div className="acc-field-control">
              <div className="acc-seg" role="group" aria-label="주기">
                <button
                  type="button"
                  aria-pressed={draft.cycle === "daily"}
                  onClick={() => setDraft((prev) => ({ ...prev, cycle: "daily" }))}
                >
                  매일
                </button>
                <button
                  type="button"
                  aria-pressed={draft.cycle === "weekly"}
                  onClick={() => setDraft((prev) => ({ ...prev, cycle: "weekly" }))}
                >
                  매주
                </button>
                <button
                  type="button"
                  aria-pressed={draft.cycle === "monthly"}
                  onClick={() => setDraft((prev) => ({ ...prev, cycle: "monthly" }))}
                >
                  매월
                </button>
              </div>
              {draft.cycle === "weekly" && (
                <div className="acc-days" role="group" aria-label="실행 요일">
                  {WEEKDAY_ORDER.map((day) => (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={draft.weekdays.includes(day)}
                      onClick={() => toggleWeekday(day)}
                    >
                      {WEEKDAY_LABEL[day]}
                    </button>
                  ))}
                </div>
              )}
              {draft.cycle === "monthly" && (
                <select
                  aria-label="매월 실행일"
                  value={draft.monthDay === null ? "last" : String(draft.monthDay)}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      monthDay: e.target.value === "last" ? null : Number(e.target.value),
                    }))
                  }
                  className="acc-select"
                >
                  {MONTH_DAYS.map((day) => (
                    <option key={day} value={String(day)}>{day}일</option>
                  ))}
                  <option value="last">말일</option>
                </select>
              )}
              <input
                type="time"
                min="09:05"
                max="15:15"
                aria-label="실행 시각"
                value={draft.timeText}
                onChange={(e) => setDraft((prev) => ({ ...prev, timeText: e.target.value }))}
                className="acc-input acc-num"
              />
            </div>
            <span className="acc-field-hint">
              정규장 09:05~15:15. 휴장일이면 다음 영업일에 실행합니다. 매일은 영업일마다입니다.
            </span>
          </div>

          <div className="acc-field">
            <label htmlFor={orderId} className="acc-field-label">호가 방식</label>
            <select
              id={orderId}
              value={draft.orderKind}
              onChange={(e) => { setKindNotice(null); setDraft((prev) => ({ ...prev, orderKind: e.target.value as AccumulateOrderKind })); }}
              className="acc-select"
            >
              {orderKindChoices(capabilities, draft.orderKind).map((choice) => (
                <option key={choice.kind} value={choice.kind} disabled={!choice.supported}>{ORDER_KIND_LABEL[choice.kind]}{choice.supported ? "" : " (지원 안 함)"}</option>
              ))}
            </select>
            <span className="acc-field-hint" data-testid="acc-order-kind-hint">{kindNotice ?? (orderKindSupported(capabilities, draft.orderKind) ? "지정가가 체결되지 않으면 장 마감까지 주문을 둡니다" : UNSUPPORTED_ORDER_KIND_HINT)}</span>
          </div>

          <div className="acc-field">
            <label htmlFor={capId} className="acc-field-label">매수 상한가</label>
            <div className="acc-field-control">
              <input
                id={capId}
                type="number"
                min={1}
                step={100}
                placeholder="없음"
                value={draft.priceCapText}
                onChange={(e) => setDraft((prev) => ({ ...prev, priceCapText: e.target.value }))}
                className="acc-input acc-input-num acc-num"
              />
              <span className="text-s text-text-2">원 이하일 때만 매수</span>
            </div>
            <span className="acc-field-hint">비우면 가격과 상관없이 삽니다</span>
          </div>

          <div className="acc-field">
            <span className="acc-field-label">실행 모드</span>
            <div className="acc-field-control">
              <div className="acc-seg" role="group" aria-label="실행 모드">
                <button
                  type="button"
                  aria-pressed={draft.mode === "dry_run"}
                  onClick={() => setDraft((prev) => ({ ...prev, mode: "dry_run" }))}
                >
                  모의 실행
                </button>
                <button
                  type="button"
                  aria-pressed={draft.mode === "live"}
                  onClick={() => setDraft((prev) => ({ ...prev, mode: "live" }))}
                >
                  실주문
                </button>
              </div>
              {draft.mode === "live" && !wasLive && !selectedAccountReady && (
                <button type="button" className="btn btn-sm" onClick={onOpenSystemSettings}>
                  시스템 설정 열기
                </button>
              )}
            </div>
            <span className="acc-field-hint">{modeHint}</span>
          </div>

          <div className="acc-preview">{buildRulePreview(draft, currentPriceWon)}</div>

          {shownError !== null && (
            <p role="alert" className="acc-error">{shownError}</p>
          )}
        </div>

        <div className="ui-dialog-foot">
          {editing !== null && onDelete !== undefined && (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={() => onDelete(editing)}
            >
              규칙 삭제
            </button>
          )}
          <span className="acc-foot-spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            취소
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            저장
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
