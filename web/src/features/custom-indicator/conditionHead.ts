import { towardParticle } from "../../lib/josa";
import type { BaseCopy } from "../../stores/conditionLink";
import { MAX_CUSTOM_INDICATORS } from "../../stores/customIndicators";
import { openLoginPrompt } from "../../stores/visitorGate";
import type { PanelState } from "./panelState";
import type { SaveView } from "./saveStatus";
import type { BaseConditionCode } from "./useBaseConditionCode";

export interface HeadStatus {
  readonly text: string;
  readonly action: { readonly label: string; readonly name: string; run(): void } | null;
}

export interface ConditionFacts {
  readonly panel: PanelState;
  readonly base: BaseCopy | null;
  readonly view: SaveView;
  readonly full: boolean;
  readonly code: BaseConditionCode;
  readonly visitor: boolean;
  readonly outgrown: boolean;
  openLatest(): void;
  revert(): void;
}

const said = (text: string): HeadStatus => ({ text, action: null });

function originalStatus({ panel, base, code, visitor, outgrown, openLatest }: ConditionFacts): HeadStatus {
  if (code.failure !== null) return { text: `조건 코드를 받지 못했습니다. ${code.failure}`, action: { label: "다시 시도", name: "조건 코드 다시 받기", run: code.retry } };
  if (code.loading) return said("조건 코드를 받는 중");
  if (visitor) return { text: "고치려면 로그인해 주세요", action: { label: "로그인", name: "로그인", run: openLoginPrompt } };
  if (outgrown) return { text: "문장의 값이 바뀌어, 고치던 코드로는 조건을 바꾸지 않습니다", action: { label: "새 코드 열기", name: "바뀐 값의 코드 열기", run: openLatest } };
  if (panel.source !== panel.compiled.source) return said("아직 끝나지 않은 코드입니다. 조건은 그대로 두고 찾습니다");
  return said(base ? `고치면 복사본이 생기고, 이 조건식의 ${base.number}번 조건만 복사본으로 바뀝니다` : "조건식에 이 조건이 없어, 고치면 내 지표에만 저장합니다");
}

function copyStatus({ panel, base, view, full, revert }: ConditionFacts): HeadStatus | null {
  if (!base) return null;
  if (view.kind === "failed") return full ? said(`내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있어 조건은 그대로 둡니다`) : null;
  if (base.phase === "wanted") return said(`복사본을 저장하면 ${base.number}번 조건을 바꿉니다`);
  if (base.phase !== "made") return null;
  const saved = view.kind === "account" || view.kind === "local" ? ". 내 지표에 저장됨" : "";
  return {
    text: `${base.number}번 조건을 복사본 ‘${panel.name}’${towardParticle(panel.name)} 바꿨습니다${saved}`,
    action: { label: "되돌리기", name: "복사본 되돌리기", run: revert },
  };
}

export const conditionStatus = (facts: ConditionFacts): HeadStatus | null => (facts.panel.stage === "original" ? originalStatus(facts) : copyStatus(facts));
