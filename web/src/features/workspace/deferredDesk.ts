import { receivedPart } from "../shell/receivedPart";

const loadDesk = () => import("./WorkspaceDesk");

export const { Part: DeferredWorkspaceDesk, preload: preloadWorkspaceDesk } = receivedPart(() => loadDesk().then((module) => module.WorkspaceDesk));

export function preloadChartDesk(): void {
  preloadWorkspaceDesk();
  void import("./ChartWindow").catch(() => {});
  void loadDesk().then((module) => module.preloadChartWindow()).catch(() => {});
}
