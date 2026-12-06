export const NARROW_HIDDEN = "창이 좁아 숨김";

export function NarrowHiddenTag() {
  return <span className="ml-auto flex-none rounded-s bg-warning-soft px-1 text-row-sub text-warning">{NARROW_HIDDEN}</span>;
}

export function NarrowHiddenNote({ labels }: { labels: readonly string[] }) {
  if (labels.length === 0) return null;
  const text = `${NARROW_HIDDEN}: ${labels.join("·")}`;
  return (
    <span className="ml-1 rounded-s bg-warning-soft px-1 text-row-sub text-warning" title={text} data-testid="narrow-hidden">
      <span aria-hidden="true">+{labels.length}</span>
      <span className="sr-only">{text}</span>
    </span>
  );
}
