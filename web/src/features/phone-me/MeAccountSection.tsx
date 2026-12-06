import { EmptyState } from "../phone-ui";

export interface MeAccountSectionProps {
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly onOpenStock: (symbol: string) => void;
}

export function MeAccountSection(_props: MeAccountSectionProps) {
  return (
    <div className="phone-me-section-body" data-testid="phone-me-account-section">
      <EmptyState kind="none" title="계좌 요약은 준비 중입니다" />
    </div>
  );
}
