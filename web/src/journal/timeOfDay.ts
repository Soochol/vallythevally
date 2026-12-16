export function parseTimeToSeconds(raw: string): number {
  const clean = raw.replace(/\D/g, "");
  if (clean.length >= 6) {
    const h = Number(clean.slice(0, 2));
    const m = Number(clean.slice(2, 4));
    const s = Number(clean.slice(4, 6));
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) return h * 3600 + m * 60 + s;
  }
  if (clean.length >= 4) {
    const h = Number(clean.slice(0, 2));
    const m = Number(clean.slice(2, 4));
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 3600 + m * 60;
  }
  const parts = raw.split(":").map(Number);
  return (parts[0] ?? 9) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}
