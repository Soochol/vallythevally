import { PageFrame } from "../pages/PageFrame";
import { PublicAccumulatePage } from "./PublicAccumulatePage";
import "./accumulatePage.css";

export function AccumulatePage() {
  return (
    <PageFrame title="주식 모으기">
      <div className="acc-page" data-testid="accumulate-page">
        <PublicAccumulatePage />
      </div>
    </PageFrame>
  );
}
