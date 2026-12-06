import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import type { KiwoomKey } from "../../api/generated/KiwoomKey";
import type { Broker } from "../../api/generated/Broker";
import type { KiwoomKeyList } from "../../api/generated/KiwoomKeyList";
import { addKiwoomKey, checkOrdersAccount, loadKiwoomLink, storeKiwoomKeys } from "../../api/system";
import { BROKERS, brokerOrder, takesAccountNumber } from "./brokers";
import { type AccountCheck, accountCheckLine, kisListingOf, kisMissingHtsId } from "./kisAccount";
import { CommandAlert, FormActions, KeyFields, KeyPortalNote, KisAccountFields } from "./KiwoomKeyFields";
import { SaveNote } from "./KiwoomKeyForm";
import { addedKey, addInput, addResult, addSteps, atLimit, brokerKeys, canAdd, defaultAlias, emptyEntry, fieldErrors, keyEntryReducer } from "./kiwoomKeys";
import { useCommand } from "./useCommand";

type Phase = { step: "closed" } | { step: "broker" } | { step: "input"; broker: Broker } | { step: "confirm"; keyId: string | null };

const CLOSED: Phase = { step: "closed" };

export function AddKeyPanel({ list, now, onOpenIpHelp, onOpenOrders }: { list: KiwoomKeyList; now: number; onOpenIpHelp(): void; onOpenOrders(keyId: string): void }) {
  const queryClient = useQueryClient();
  const command = useCommand();
  const brokers = brokerOrder();
  const steps = addSteps(brokers);
  const [phase, setPhase] = useState<Phase>(CLOSED);
  const [entry, dispatch] = useReducer(keyEntryReducer, defaultAlias(list.keys, brokers[0]!), emptyEntry);
  const empty = list.keys.length === 0;
  const showingResult = phase.step === "confirm" && list.keys.some((key) => key.keyId === phase.keyId);
  const shown: Phase = showingResult ? phase : empty ? (phase.step === "input" || phase.step === "broker" ? phase : firstInputPhase(steps, brokers)) : phase.step === "confirm" ? CLOSED : phase;
  const close = () => {
    dispatch({ type: "reset", alias: defaultAlias(list.keys, brokers[0]!) });
    setPhase(CLOSED);
  };

  useEffect(() => {
    if (empty) dispatch({ type: "reset", alias: defaultAlias([], brokers[0]!) });
  }, [empty]);

  if (shown.step === "closed") {
    const full = brokers.every((broker) => atLimit(list, broker));
    return full ? (
      <p className="sys-text-m text-text-2">키는 {list.limit}개까지입니다</p>
    ) : (
      <button type="button" className="btn self-start" onClick={() => { dispatch({ type: "reset", alias: defaultAlias(list.keys, brokers[0]!) }); setPhase(firstInputPhase(steps, brokers)); }}>＋ 계좌 연결 더하기</button>
    );
  }

  if (shown.step === "broker") {
    return (
      <div className="flex flex-col gap-2" aria-label="증권사 고르기" role="group">
        <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
          {brokers.map((broker) => {
            const full = atLimit(list, broker);
            return (
              <button key={broker} type="button" disabled={full} className="flex min-h-16 flex-col items-start gap-0.5 rounded-m border border-[var(--line-strong)] bg-raised p-3 text-left hover:bg-overlay disabled:cursor-not-allowed disabled:border-line disabled:text-text-3 disabled:hover:bg-raised" onClick={() => { dispatch({ type: "reset", alias: defaultAlias(list.keys, broker) }); setPhase({ step: "input", broker }); }}>
                <span className="font-semibold">{BROKERS[broker].name}</span>
                <span className="sys-text-s text-text-2">{BROKERS[broker].blurb}</span>
                <span className="sys-text-s text-text-3">{full ? `${list.limit}개까지입니다` : `남은 자리 ${list.limit - brokerKeys(list, broker).length}개`}</span>
              </button>
            );
          })}
        </div>
        {!empty && <FormActions><button type="button" className="btn" onClick={close}>취소</button></FormActions>}
      </div>
    );
  }

  if (shown.step === "confirm") {
    const added = list.keys.find((key) => key.keyId === shown.keyId);
    const result = added ? addResult(added.link, now) : null;
    return (
      <div role="status" className="flex flex-col gap-2" data-testid="add-result">
        {added && result && <p className="sys-text-m text-text"><span className="font-semibold">{added.alias}</span> · <span data-tone={result.tone} className="data-[tone=error]:text-danger data-[tone=ok]:text-success data-[tone=wait]:text-warning">{result.text}</span></p>}
        {added && kisListingOf(added) !== null && <KisAccountResult added={added} />}
        <FormActions>
          <button type="button" className="btn" onClick={close}>닫기</button>
          {added && kisListingOf(added) !== null && <button type="button" className="btn-primary" onClick={() => { const keyId = added.keyId; close(); onOpenOrders(keyId); }}>주문 사용 켜기로</button>}
        </FormActions>
      </div>
    );
  }

  const inputBroker = shown.broker;
  const save = async () => {
    const input = addInput(entry, inputBroker);
    let keyId: string | null = null;
    const saved = await command.run(async () => {
      const next = await addKiwoomKey(input);
      await storeKiwoomKeys(queryClient, next);
      keyId = addedKey(list.keys, next.keys)?.keyId ?? null;
      if (list.keys.length === 0) await loadKiwoomLink();
    });
    if (!saved) return;
    dispatch({ type: "reset", alias: "" });
    setPhase({ step: "confirm", keyId });
  };

  const errors = fieldErrors(command.error);

  return (
    <form aria-label="키 더하기" className="flex flex-col gap-3" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (canAdd(entry, inputBroker) && !command.busy) void save(); }}>
      {brokers.length > 1 && <p className="sys-text-s font-semibold text-text-2" data-testid="add-broker">{BROKERS[inputBroker].name}</p>}
      <KeyPortalNote broker={inputBroker} />
      <KeyFields entry={entry} dispatch={dispatch} disabled={command.busy} errors={errors} />
      {takesAccountNumber(inputBroker) && <KisAccountFields entry={entry} dispatch={dispatch} disabled={command.busy} errors={errors} />}
      <FormActions>
        {!empty && <button type="button" className="btn" onClick={close}>취소</button>}
        <button type="submit" className="btn-primary" disabled={command.busy || !canAdd(entry, inputBroker)}>저장하고 연결</button>
      </FormActions>
      {inputBroker === "kis" ? (
        <>
          <SaveNote note="kisConnectsAtOnce" />
          <p className="sys-text-s text-text-2">이 계좌로 잔고 조회를 한 번 해 계좌를 확인합니다. 주문 사용은 따로 켭니다</p>
        </>
      ) : (
        <SaveNote note="connectsAtOnce" onOpenIpHelp={onOpenIpHelp} />
      )}
      <CommandAlert error={command.error} mapped={Object.keys(errors).length > 0} />
    </form>
  );
}

function firstInputPhase(steps: readonly string[], brokers: readonly Broker[]): Phase {
  return steps[0] === "broker" ? { step: "broker" } : { step: "input", broker: brokers[0]! };
}

function KisAccountResult({ added }: { added: KiwoomKey }) {
  const [check, setCheck] = useState<AccountCheck>({ state: "waiting" });
  const connected = added.link.state === "connected";
  const settled = added.link.state === "failed" || added.link.state === "disconnected" || added.link.state === "noKey";

  useEffect(() => {
    if (!connected) return;
    let live = true;
    setCheck({ state: "checking" });
    checkOrdersAccount(added.keyId).then(
      (result) => { if (live) setCheck({ state: "ok", tail: result.accountTail }); },
      (error: unknown) => { if (live) setCheck({ state: "failed", message: error instanceof Error ? error.message : "계좌를 확인하지 못했습니다" }); },
    );
    return () => { live = false; };
  }, [added.keyId, connected]);

  const line = accountCheckLine(check);
  return (
    <>
      {!settled && <p className="sys-text-m text-text data-[tone=error]:text-danger data-[tone=ok]:text-success" data-testid="kis-account-check" data-tone={line.tone}>{line.text}</p>}
      {kisMissingHtsId(kisListingOf(added)) && <p className="sys-text-s text-text-2">HTS ID가 없어 체결 알림은 받지 않습니다</p>}
      <p className="sys-text-s text-text-2">주문은 아직 꺼져 있습니다</p>
    </>
  );
}
