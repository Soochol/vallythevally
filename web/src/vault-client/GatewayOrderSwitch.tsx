import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiRequestError } from "../api/http";
import { ORDERS_QUERY_KEY, switchOrders, useOrdersStatus } from "../api/system";
import { ORDER_LOCK_TEXT, webOrderLocked } from "../features/order/orderAccount";

export function GatewayOrderSwitch() {
  const status = useOrdersStatus();
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = status.data;
  const accounts = data?.accounts.filter((account) => !webOrderLocked(account.broker)) ?? [];
  if (!data || accounts.length === 0) {
    return (
      <p className="text-m text-text-3" data-testid="gateway-orders">
        {data === undefined ? "계좌를 읽는 중" : data.accounts.length > 0 ? ORDER_LOCK_TEXT : data.message}
      </p>
    );
  }
  const first = accounts[0]!;
  const on = data.state === "on";
  const apply = async (enabled: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      queryClient.setQueryData(ORDERS_QUERY_KEY, await switchOrders({ enabled, confirmAccountTail: enabled ? typed.trim() : null, keyId: first.keyId }));
      setTyped("");
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : "주문 사용을 바꾸지 못했습니다");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-[var(--sys-tile-py,var(--size-8))]" data-testid="gateway-orders">
      <ul className="text-m">
        {accounts.map((account) => (
          <li key={account.keyId}>
            {account.alias} · ****-**{account.accountTail}
          </li>
        ))}
      </ul>
      <p className="text-m" role="status" data-testid="gateway-orders-state">
        주문 사용 {on ? "켜짐" : "꺼짐"} · 연결된 모든 계좌에 함께 적용됩니다
      </p>
      {on ? (
        <button type="button" className="btn self-start" disabled={busy} onClick={() => void apply(false)}>
          주문 끄기
        </button>
      ) : (
        <div className="flex items-center gap-2">
          <label className="text-m">
            {first.alias} 계좌번호 끝 2자리
            <input className="ui-field ml-2 w-16 text-center font-mono" inputMode="numeric" maxLength={2} value={typed} onChange={(event) => setTyped(event.target.value)} />
          </label>
          <button type="button" className="btn-primary" disabled={busy || typed.trim().length !== 2} onClick={() => void apply(true)}>
            주문 켜기
          </button>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-m text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
