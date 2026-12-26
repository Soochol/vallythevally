const TOOL_RAIL_RESERVE_PX = 60;
const RAIL_RESERVE_PX = 56;

export const canvasWidthAt = (viewportWidth: number): number => viewportWidth - TOOL_RAIL_RESERVE_PX - RAIL_RESERVE_PX;
