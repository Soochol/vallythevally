import { useOrdersStatus } from "../api/system";
import { ORDER_LOCK_TEXT, webOrderLocked } from "../features/order/orderAccount";

export function GatewayOrderSwitch() {
  const { data } = useOrdersStatus();
  const accounts = data?.accounts.filter((account) => !webOrderLocked(account.broker)) ?? [];
  if (accounts.length === 0) {
    return (
      <p className="text-m text-text-3" data-testid="gateway-orders">
        {data === undefined ? "계좌를 읽는 중" : data.accounts.length > 0 ? ORDER_LOCK_TEXT : data.message}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1" data-testid="gateway-orders">
      {accounts.map((account) => (
        <li key={account.keyId} className="text-m">
          {account.alias} · <span className="font-mono">****-**{account.accountTail}</span>
        </li>
      ))}
    </ul>
  );
}
