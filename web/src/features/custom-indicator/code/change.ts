export interface CodeChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export function applyChanges(source: string, changes: readonly CodeChange[]): string {
  return [...changes].sort((a, b) => b.from - a.from || b.to - a.to).reduce((out, change) => out.slice(0, change.from) + change.insert + out.slice(change.to), source);
}

export function changeBetween(before: string, after: string): CodeChange {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from += 1;
  let tail = 0;
  while (tail < before.length - from && tail < after.length - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { from, to: before.length - tail, insert: after.slice(from, after.length - tail) };
}
