import { dartReportUrl } from "../market-page/proFormat";
import type { AfterItem } from "./afterModel";
import { dayName } from "./stockPageModel";

function What({ item: { text, note, receiptNo } }: { readonly item: AfterItem }) {
  const url = receiptNo === null ? null : dartReportUrl(receiptNo);
  return (
    <p>
      {url === null ? text : <a href={url} target="_blank" rel="noreferrer" aria-label={`${text} 공시 새 탭`}>{text}</a>}
      {note !== "" && <small>{note}</small>}
    </p>
  );
}

export function AfterStory({ items }: { readonly items: readonly AfterItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="stock-section" aria-label="이 글 뒤에 생긴 일">
      <h3 className="page-part-title">이 글 뒤에 생긴 일 <small className="stock-note">{items.length}건</small></h3>
      <ul className="stock-after">
        {items.map((item) => (
          <li key={item.id} data-strong={item.kind === "실적" || undefined}>
            <time dateTime={item.date}>{dayName(item.date)}</time>
            <span>{item.kind}</span>
            <What item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}
