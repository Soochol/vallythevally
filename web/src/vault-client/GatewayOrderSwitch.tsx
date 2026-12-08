import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { OrdersAccount } from "../api/generated/OrdersAccount";
import type { OrdersSwitchInput } from "../api/generated/OrdersSwitchInput";
import { ApiRequestError } from "../api/http";
import { ORDERS_QUERY_KEY, switchOrders, useOrdersStatus } from "../api/system";
import { DialogFrame } from "../features/dialog/DialogParts";
import { ORDER_LOCK_TEXT, webOrderLocked } from "../features/order/orderAccount";
import { digitsOnly, isTailInput } from "../features/system-settings/kisAccount";
import { Notice } from "../features/ui/Notice";
import { Switch } from "../features/ui/Switch";

function useSwitchRequest() {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async (input: OrdersSwitchInput): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      queryClient.setQueryData(ORDERS_QUERY_KEY, await switchOrders(input));
      return true;
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : "주문 사용을 바꾸지 못했습니다");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, send };
}

function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="text-m text-danger">
      {text}
    </p>
  );
}

function RealOrderDialog({ account, accountCount, onClose }: { account: OrdersAccount; accountCount: number; onClose(): void }) {
  const titleId = useId();
  const [typed, setTyped] = useState("");
  const request = useSwitchRequest();
  const closeUnlessSending = () => {
    if (!request.busy) onClose();
  };
  const enable = async () => {
    if (await request.send({ enabled: true, confirmAccountTail: typed, keyId: account.keyId })) onClose();
  };
  return (
    <DialogFrame labelledBy={titleId} width="w-[min(360px,calc(100vw-32px))]" size="compact" onClose={closeUnlessSending}>
      <div className="ui-dialog-head">
        <h2 id={titleId}>실전 주문 켜기</h2>
      </div>
      <div className="flex flex-col gap-3 px-[var(--ui-dlg-pad)]">
        <Notice tone="warning">
          실제 체결됩니다{accountCount > 1 ? ` · 연결된 계좌 ${accountCount}개에 모두 적용` : null}
        </Notice>
        <p className="text-m">
          {account.alias} · <span className="font-mono">****-**{account.accountTail}</span>
        </p>
        <label className="text-m flex items-center justify-between gap-2">
          계좌번호 끝 2자리
          <input autoFocus className="ui-field w-16 text-center font-mono" inputMode="numeric" autoComplete="off" disabled={request.busy} value={typed} onChange={(event) => setTyped(digitsOnly(event.target.value))} />
        </label>
        <Problem text={request.problem} />
      </div>
      <div className="ui-dialog-foot justify-end">
        <button type="button" className="btn" disabled={request.busy} onClick={onClose}>
          취소
        </button>
        <button type="button" className="btn-danger" disabled={request.busy || !isTailInput(typed)} onClick={() => void enable()}>
          실전 주문 켜기
        </button>
      </div>
    </DialogFrame>
  );
}

export function GatewayOrderSwitch() {
  const { data } = useOrdersStatus();
  const turnOff = useSwitchRequest();
  const [confirmingKeyId, setConfirmingKeyId] = useState<string | null>(null);
  const accounts = data?.accounts.filter((account) => !webOrderLocked(account.broker)) ?? [];
  const first = accounts[0];
  const on = data?.state === "on";
  if (confirmingKeyId !== null && (on || confirmingKeyId !== first?.keyId)) setConfirmingKeyId(null);
  if (!data || !first) {
    return (
      <p className="text-m text-text-3" data-testid="gateway-orders">
        {data === undefined ? "계좌를 읽는 중" : data.accounts.length > 0 ? ORDER_LOCK_TEXT : data.message}
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1" data-testid="gateway-orders">
      <Switch
        size="sm"
        label="주문"
        ariaLabel="주문 사용"
        checked={on}
        disabled={turnOff.busy}
        onChange={(next) => (next ? setConfirmingKeyId(first.keyId) : void turnOff.send({ enabled: false, confirmAccountTail: null, keyId: first.keyId }))}
      />
      <Problem text={turnOff.problem} />
      {confirmingKeyId === first.keyId ? <RealOrderDialog account={first} accountCount={accounts.length} onClose={() => setConfirmingKeyId(null)} /> : null}
    </div>
  );
}
