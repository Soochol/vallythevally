import type { SheetPaneLayout } from "../community/sheetLayout";
import { SheetSplitPanes } from "../community/SheetSplitPanes";
import { useAccountStore } from "../../stores/account";
import { useCommPanelStore } from "../../stores/commPanel";
import { EmptyState } from "../overlay/State";
import { MyRequestList, MyRequestThread } from "./MyRequestPanes";
import { RequestComposer } from "./RequestComposer";
import { useMyRequests } from "./useMyRequests";
import "./requests.css";

function SignedInRequestsSheet({ layout }: { readonly layout: SheetPaneLayout }) {
  const selectedId = useCommPanelStore((s) => s.selectedRequestId);
  const selectRequest = useCommPanelStore((s) => s.selectRequest);
  const composeRequest = useCommPanelStore((s) => s.composeRequest);
  const shownId = layout === "split" ? selectedId : null;
  const requests = useMyRequests({ selectedId: shownId, onCreated: selectRequest, onDeleted: composeRequest });

  return (
    <SheetSplitPanes
      layout={layout}
      list={
        <div className="rq-list rq-sheet-list" aria-label="내 요청 목록">
          <MyRequestList requests={requests} selectedId={shownId} onSelect={(item) => selectRequest(item.id)} />
        </div>
      }
      detail={
        shownId !== null ? (
          <MyRequestThread requests={requests} withReply />
        ) : (
          <RequestComposer onCreated={requests.handleCreated} />
        )
      }
      detailClassName="rq-sheet-detail"
    />
  );
}

export function RequestsSheetTab({ layout }: { readonly layout: SheetPaneLayout }) {
  const signedIn = useAccountStore((s) => s.status?.state === "signed_in");
  if (!signedIn) return <EmptyState title="로그인 후 요청사항을 보낼 수 있습니다" />;
  return <SignedInRequestsSheet layout={layout} />;
}
