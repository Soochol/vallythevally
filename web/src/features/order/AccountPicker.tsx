import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { fullAccount } from "../direct-feed/accountNumber";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopItem, PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import { openSystemSettings } from "../system-settings/open";
import { fetchAccountNumber } from "./orderApi";
import { accountNumberText, canPick, MANAGE_ACCOUNTS_TEXT, type OrderAccountChoice, optionNote, optionNumber, selectedKeyAlias, withBrokerTag } from "./orderAccount";
import { listAnchorRect, listWidthIn, listWindowOf } from "./listPopover";

function useAccountNumberText(choice: OrderAccountChoice, maskAccount: boolean): { text: string; failure: string | undefined } {
  const current = choice.current;
  const ref = current?.ref ?? null;
  const reveal = !maskAccount && current !== null && current.tail !== null && ref !== null;
  const lookup = useQuery({ queryKey: ["trading", "account-number", ref], queryFn: ({ signal }) => fetchAccountNumber(ref, signal), enabled: reveal, gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false });
  const failure = reveal && lookup.isError ? (lookup.error instanceof Error ? lookup.error.message : "계좌번호를 불러오지 못했습니다") : undefined;
  const text = reveal && lookup.data ? withBrokerTag(current.brokerTag, fullAccount(current.broker, lookup.data.accountNumber)) : accountNumberText(current?.brokerTag ?? null, current?.tail ?? null);
  return { text, failure };
}

interface Props {
  readonly choice: OrderAccountChoice;
  readonly maskAccount: boolean;
  readonly onPick: (accountRef: string) => void;
}

export function AccountOptions({ choice, onPicked }: { readonly choice: OrderAccountChoice; readonly onPicked: (accountRef: string | null) => void }) {
  return (
    <div role="radiogroup" aria-label="주문 계좌">
      {choice.accounts.map((account) => {
        const note = optionNote(account);
        const number = optionNumber(account, choice.accounts);
        const checked = account.keyId === choice.current?.keyId;
        const pickable = account.state === "on" && account.accountRef !== null;
        return (
          <PopItem key={account.keyId} role="radio" selected={checked} aria-disabled={!pickable} data-testid="account-option" data-key-id={account.keyId} data-off={pickable ? undefined : ""} meta={note === null ? number : `${number} · ${note}`} onClick={() => { if (pickable) onPicked(account.accountRef !== choice.current?.ref ? account.accountRef : null); }}>
            {account.alias}
          </PopItem>
        );
      })}
    </div>
  );
}

export function AccountLabel({ choice, maskAccount, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const number = useAccountNumberText(choice, maskAccount);
  const tail = choice.current?.tail ?? null;
  const shortText = tail === null ? undefined : `••${tail}`;
  if (!canPick(choice.accounts)) return <span className="od-account-label select-text" data-private="" data-testid="account-label" title={number.failure ?? number.text}><span className="od-account-text" data-short={shortText}><span>{number.text}</span></span></span>;
  const alias = selectedKeyAlias(choice);
  const labelText = alias === null ? number.text : `${alias} · ${number.text}`;
  const shownText = maskAccount ? (alias ?? number.text) : labelText;
  const window = listWindowOf(opener.current);
  return (
    <>
      <TextButton ref={opener} className="od-account-label od-account-pick" data-private="" data-testid="account-label" title={number.failure ?? labelText} aria-haspopup="dialog" expanded={open} onClick={() => setOpen((was) => !was)}>
        <span className="od-account-text" data-short={shortText}><span>{shownText}</span></span>
        <ChevronIcon size={12} />
      </TextButton>
      {open && (
        <Popover solid anchor={opener} anchorRect={() => listAnchorRect(opener.current)} style={window && { width: listWidthIn(window) }} releasesClick={(target) => opener.current?.contains(target) === true} onClose={() => setOpen(false)} role="dialog" aria-label="주문 계좌" className="od-list-pop od-account-menu" data-testid="account-menu">
          <PopoverFrame
            head={{ title: "주문 계좌", aside: "모든 호가주문창" }}
            footer={(
              <>
                <span className="od-hint">{MANAGE_ACCOUNTS_TEXT}</span>
                <TextButton data-testid="account-manage" onClick={() => { setOpen(false); openSystemSettings("kiwoom"); }}>열기</TextButton>
              </>
            )}
          >
            <AccountOptions choice={choice} onPicked={(accountRef) => { if (accountRef !== null) onPick(accountRef); setOpen(false); }} />
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
