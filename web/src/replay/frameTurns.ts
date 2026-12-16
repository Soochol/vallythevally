export type FrameTurn = (now: number, sharers: number) => void;

const waiting: FrameTurn[] = [];
let frameId = 0;

function serveNext(now: number): void {
  const sharers = waiting.length;
  frameId = sharers > 1 ? requestAnimationFrame(serveNext) : 0;
  waiting.shift()?.(now, sharers);
}

export function requestFrameTurn(turn: FrameTurn): void {
  waiting.push(turn);
  if (frameId === 0) frameId = requestAnimationFrame(serveNext);
}

export function cancelFrameTurn(turn: FrameTurn): void {
  const index = waiting.indexOf(turn);
  if (index === -1) return;
  waiting.splice(index, 1);
  if (waiting.length > 0) return;
  cancelAnimationFrame(frameId);
  frameId = 0;
}
