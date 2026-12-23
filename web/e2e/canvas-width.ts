import { RAIL_RESERVE_PX } from "../src/features/community/sheetLayout";

const TOOL_RAIL_RESERVE_PX = 60;

export const canvasWidthAt = (viewportWidth: number): number => viewportWidth - TOOL_RAIL_RESERVE_PX - RAIL_RESERVE_PX;
