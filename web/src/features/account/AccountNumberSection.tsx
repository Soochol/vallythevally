import { CheckIcon, CopyIcon } from "../../ui/icons";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { shortAccountId } from "./provider";

export function AccountNumberSection({ accountId }: { accountId: string }) {
  const { copiedText, copy } = useClipboardCopy();
  const number = shortAccountId(accountId);
  const copied = copiedText === number;
  return (
    <section aria-label="계정 번호" className="acct-rows">
      <div className="acct-row">
        <div className="acct-row-text">
          <b>계정 번호</b>
          <span>문의할 때 알려 주는 번호입니다</span>
        </div>
        <span className="acct-number" data-testid="account-number">{number}</span>
        <button type="button" className="icon-btn phone:!h-11 phone:!w-11" aria-label={copied ? "계정 번호 복사됨" : "계정 번호 복사"} onClick={() => void copy(number)}>
          {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
        </button>
      </div>
    </section>
  );
}
