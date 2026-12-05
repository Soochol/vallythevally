import { useMockEnvironment } from "../../stores/kiwoomLink";
import { TabTitle } from "../tab-title/TabTitle";

export function MockBadge() {
  const mock = useMockEnvironment();
  return (
    <>
      <TabTitle />
      {mock && <span className="ui-badge mock-badge" data-tone="warning" role="status" title="키움 모의투자 서버에 연결합니다. 실계좌가 아닙니다">모의투자</span>}
    </>
  );
}
