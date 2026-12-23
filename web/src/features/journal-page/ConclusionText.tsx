import type { WhereConclusionSegment } from "./journalWhereModel";

export function ConclusionText({
  segments,
  testId,
}: {
  readonly segments: readonly WhereConclusionSegment[];
  readonly testId: string;
}) {
  return (
    <p className="jrn-v2-conclusion" data-testid={testId}>
      {segments.map((seg, idx) => {
        if (seg.emphasis === "up") return <b key={idx} className="jrn-up">{seg.text}</b>;
        if (seg.emphasis === "dn") return <b key={idx} className="jrn-dn">{seg.text}</b>;
        if (seg.emphasis === "strong") return <b key={idx}>{seg.text}</b>;
        return <span key={idx}>{seg.text}</span>;
      })}
    </p>
  );
}
