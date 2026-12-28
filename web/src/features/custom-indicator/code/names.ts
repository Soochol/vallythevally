export function numberedName(base: string, taken: ReadonlySet<string>): string {
  let count = 1;
  while (taken.has(`${base} ${count}`)) count += 1;
  return `${base} ${count}`;
}

export function freshName(base: string, taken: ReadonlySet<string>, join = " "): string {
  if (!taken.has(base)) return base;
  let count = 2;
  while (taken.has(`${base}${join}${count}`)) count += 1;
  return `${base}${join}${count}`;
}
