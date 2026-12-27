import { DrawingToolbar } from "../drawings/DrawingToolbar";
import { WorkspaceStage } from "../overview/WorkspaceStage";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { WindowVisibleProvider } from "./windowVisibility";

export const preloadChartWindow = WINDOW_KIND_VIEWS.chart.content.preload;

export function WorkspaceDesk({ shown }: { readonly shown: boolean }) {
  return (
    <WindowVisibleProvider value={shown}>
      <DrawingToolbar />
      <WorkspaceStage shown={shown} />
    </WindowVisibleProvider>
  );
}
