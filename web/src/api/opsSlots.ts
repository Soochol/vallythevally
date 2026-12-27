const OPS_CONCURRENCY = 2;

let active = 0;
const waiting: (() => void)[] = [];

export async function withinOpsSlots<T>(read: () => Promise<T>): Promise<T> {
  if (active < OPS_CONCURRENCY) active += 1;
  else await new Promise<void>((start) => waiting.push(start));
  try {
    return await read();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}
