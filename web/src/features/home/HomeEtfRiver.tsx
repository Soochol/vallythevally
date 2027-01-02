import { useRef, useState } from "react";
import { FlowSection, type FlowChoice } from "../etf-page/desktop/FlowSection";
import { sectionDomId, sectionOf } from "../market-page/marketSections";
import { useOpenOrLogin } from "../pages/openOrLogin";
import { useSeen } from "./useSeen";
import "../etf-page/desktop/etfDesktop.css";

const SECTION = sectionOf("funds");
const FIRST_CHOICE: FlowChoice = { window: "5", scope: "themes", theme: null };

export function HomeEtfRiver({ onPickStock }: { readonly onPickStock: (code: string, trigger: HTMLElement) => void }) {
  const open = useOpenOrLogin();
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  const [choice, setChoice] = useState(FIRST_CHOICE);
  return (
    <section ref={ref} id={sectionDomId(SECTION.id)} className="mk-section page-section" data-section={SECTION.id} data-group={SECTION.group} aria-label={SECTION.title}>
      <div className="eb-page home-etf-river">
        {seen && (
          <FlowSection
            choice={choice}
            holdingsDate={null}
            startHere={false}
            nested
            onChoice={(patch) => setChoice((current) => ({ ...current, ...patch }))}
            onOpenFund={(code, trigger) => open(`/etf?code=${encodeURIComponent(code)}`, trigger)}
            onOpenStock={onPickStock}
          />
        )}
      </div>
    </section>
  );
}
