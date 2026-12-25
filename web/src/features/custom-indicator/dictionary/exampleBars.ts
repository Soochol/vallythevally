const COUNT = 230;
const DAY_SECONDS = 86_400;
const FIRST_DAY = 1_735_689_600;

function makeBars() {
  let seed = 77;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const column = () => new Float64Array(COUNT);
  const t = column();
  const open = column();
  const high = column();
  const low = column();
  const close = column();
  const volume = column();
  const program = column();
  let price = 52_000;
  let flow = 0;
  for (let i = 0; i < COUNT; i++) {
    const drift = Math.sin(i / 23) * 0.0055 + 0.0008;
    const move = drift + (random() - 0.5) * 0.034;
    const next = Math.round((price * (1 + move)) / 100) * 100;
    t[i] = FIRST_DAY + i * DAY_SECONDS;
    open[i] = price;
    close[i] = next;
    high[i] = Math.max(price, next) + Math.round(random() * 7) * 100;
    low[i] = Math.min(price, next) - Math.round(random() * 7) * 100;
    volume[i] = Math.round((2.2 + Math.abs(move) * 95 + random() * 1.6) * 1_000_000);
    flow = flow * 0.8 + drift * 26 + (random() - 0.5) * 0.13;
    program[i] = Math.round(volume[i]! * next * 0.3 * (flow * 0.6 + (random() - 0.5) * 0.1));
    price = next;
  }
  return { t, open, high, low, close, volume, program };
}

export const EXAMPLE_BARS = makeBars();
