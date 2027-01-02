import type { StockBusiness } from "../../api/generated/StockBusiness";
import { dartReportUrl } from "../market-page/proFormat";
import { BusinessMix } from "./BusinessMix";
import { mixNote } from "./businessModel";

export function BusinessHead({ business }: { readonly business: StockBusiness }) {
  const { line, parts, receiptNo } = business;
  const url = dartReportUrl(receiptNo);
  return (
    <section className="stock-business" aria-label="무엇으로 버는 회사인가">
      <p className="stock-business-line">{line}</p>
      {parts.length > 0 && (
        <>
          <BusinessMix parts={parts} />
          <p className="stock-note">{mixNote(business)}{url !== null && <>. <a href={url} target="_blank" rel="noreferrer">회사 보고서</a></>}</p>
        </>
      )}
    </section>
  );
}
