const MIN_WIDTH = 560;
const MIN_HEIGHT = 480;

const isUncovered = (chart: HTMLElement, { left, top, width, height }: DOMRect): boolean =>
  chart.contains(document.elementFromPoint(left + width / 2, top + height / 2));

export function popupChart(): HTMLElement | null {
  const charts = [...document.querySelectorAll<HTMLElement>('section[data-cell]:not([aria-busy="true"])')]
    .map((chart) => ({ chart, box: chart.getBoundingClientRect() }))
    .filter(({ chart, box }) => box.width >= MIN_WIDTH && box.height >= MIN_HEIGHT && isUncovered(chart, box))
    .sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height);
  return charts[0]?.chart ?? null;
}
