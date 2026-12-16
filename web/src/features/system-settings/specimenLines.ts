export const SPECIMEN_FRAME_PX = 192;
export const SPECIMEN_LADDER_LINES = 10;
export const PHONE_LADDER_ROW_PX = 44;

export const visibleLineCount = (rowPx: number): number => Math.floor(SPECIMEN_FRAME_PX / rowPx);

export const listLineCaption = (rowPx: number): string => `이 높이에 ${visibleLineCount(rowPx)}줄`;

export const ladderLineCaption = (rowPx: number): string =>
  visibleLineCount(rowPx) >= SPECIMEN_LADDER_LINES ? `${SPECIMEN_LADDER_LINES}줄 모두 보임` : listLineCaption(rowPx);

export const renderedLineCount = (rowPx: number, available: number): number => Math.min(available, Math.ceil(SPECIMEN_FRAME_PX / rowPx));
