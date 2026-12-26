import type { Size } from "./canvas/geometry";

const WORKSPACE_SIDE_BARS_PX = 116;
const WORKSPACE_TOP_AND_STATUS_BARS_PX = 76;

export const windowWorkspaceSize = (): Size => ({ w: window.innerWidth - WORKSPACE_SIDE_BARS_PX, h: window.innerHeight - WORKSPACE_TOP_AND_STATUS_BARS_PX });
