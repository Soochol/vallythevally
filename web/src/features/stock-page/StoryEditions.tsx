import { useRef, useState } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { StockStoryEdition } from "../../api/generated/StockStoryEdition";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { Menu } from "../menu/Menu";
import { datedName, dayName } from "./stockPageModel";

interface Props {
  readonly editions: readonly StockStoryEdition[];
  readonly shown: KstDate;
  readonly onShow: (date: KstDate) => void;
}

export function StoryEditions({ editions, shown, onShow }: Props) {
  const [listing, setListing] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (editions.length < 2) return null;
  const index = editions.findIndex(({ date }) => date === shown);
  const thisYear = editions[0]!.date.slice(0, 4);
  const [newer, older] = [editions[index - 1], editions[index + 1]];
  return (
    <nav className="stock-editions" aria-label="이야기 날짜">
      <button type="button" className="icon-btn" aria-label="이전 이야기" disabled={older === undefined} onClick={() => older !== undefined && onShow(older.date)}><ChevronLeftIcon size={16} /></button>
      <button ref={opener} type="button" className="btn-ghost" aria-haspopup="menu" aria-expanded={listing} onClick={() => setListing(!listing)}>{datedName(shown)} 기준</button>
      <button type="button" className="icon-btn" aria-label="다음 이야기" disabled={newer === undefined} onClick={() => newer !== undefined && onShow(newer.date)}><ChevronRightIcon size={16} /></button>
      {listing && (
        <Menu
          label="이야기 목록"
          className="stock-editions-menu"
          root={opener}
          items={editions.map(({ date, title }) => ({ kind: "radio", label: title, value: date, hint: date.startsWith(thisYear) ? dayName(date) : datedName(date), checked: date === shown, onSelect: () => { setListing(false); onShow(date); } }))}
          onClose={() => setListing(false)}
        />
      )}
    </nav>
  );
}
