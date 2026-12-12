import { maskedAccount } from "../direct-feed/accountNumber";
import { seatTotal } from "../../vault-client/directFeedCopy";

export interface ConnectedAccount {
  readonly id: string;
  readonly alias: string;
  readonly account: string | null;
}

export function ConnectedAccounts({ accounts, place }: { accounts: readonly ConnectedAccount[]; place: string }) {
  return (
    <div className="flex flex-col gap-1">
      <ul aria-label="연결한 계좌" className="flex flex-col gap-1 text-m text-text">
        {accounts.map((account) => (
          <li key={account.id} className="flex flex-wrap items-center gap-2">
            <span aria-hidden="true" className="size-2 rounded-round bg-success" />
            <span className="font-semibold">{account.alias}</span>
            {account.account !== null && <span className="num">{maskedAccount(account.account)}</span>}
            <span className="text-s text-text-2">연결됨</span>
          </li>
        ))}
      </ul>
      <p className="text-s text-text-2">
        실시간 자리 {seatTotal(accounts.length)} · 시세와 잔고를 {place}에서 받습니다.
      </p>
    </div>
  );
}
