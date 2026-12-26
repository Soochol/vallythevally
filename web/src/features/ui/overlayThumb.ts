const MIN_THUMB_PX = 24;

interface ScrollExtent {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface OverlayThumb {
  readonly offset: number;
  readonly length: number;
}

const thumbLength = ({ scrollHeight, clientHeight }: ScrollExtent): number =>
  Math.min(clientHeight, Math.max(MIN_THUMB_PX, (clientHeight * clientHeight) / scrollHeight));

export function overlayThumb(extent: ScrollExtent): OverlayThumb | null {
  const scrollRange = extent.scrollHeight - extent.clientHeight;
  if (extent.clientHeight <= 0 || scrollRange <= 1) return null;
  const length = thumbLength(extent);
  const progress = Math.min(1, Math.max(0, extent.scrollTop / scrollRange));
  return { offset: progress * (extent.clientHeight - length), length };
}

export function scrollTopForDrag(extent: ScrollExtent, startScrollTop: number, movedPx: number): number {
  const track = extent.clientHeight - thumbLength(extent);
  return track <= 0 ? startScrollTop : startScrollTop + (movedPx * (extent.scrollHeight - extent.clientHeight)) / track;
}
