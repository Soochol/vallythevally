import { useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLinkIcon } from "../../ui/icons";
import { IpCopyChip, useClipboardCopy } from "../ui/IpCopyChip";
import { type PortalAction, type PortalButton, type PortalSpot, stagesOf } from "./portalWalks";
import { useFloatingWindow } from "./useFloatingWindow";

const GUIDE_TITLE = "포털 안내";
const GUIDE_SIZE = { width: 344, height: 352 } as const;

const SPOT: Record<PortalSpot, { readonly label: string; readonly left: string; readonly top: string }> = {
  page_bottom: { label: "화면 맨 아래 가운데", left: "50%", top: "84%" },
  app_key_row: { label: "화면 아래쪽 오른쪽 끝", left: "86%", top: "58%" },
  app_secret_row: { label: "화면 아래쪽 오른쪽 끝", left: "86%", top: "78%" },
};

const LOOK: Record<PortalButton["look"], string> = {
  button: "rounded-s border-line-strong",
  tab: "border-line-strong",
  menu: "rounded-s border-transparent",
};

interface PortalGuideProps {
  walk: readonly PortalAction[];
  portalUrl: string;
  ip: string | null;
  onFinished(): void;
}

interface FloatingPortalLinkProps extends PortalGuideProps {
  fallbackLabel: string;
}

function usePortalGuideSteps(walk: readonly PortalAction[], onFinished: () => void) {
  const [position, setPosition] = useState(0);
  const floating = useFloatingWindow(GUIDE_TITLE, GUIDE_SIZE);
  const isLast = position === walk.length - 1;
  const back = () => setPosition(position - 1);
  const forward = () => setPosition(position + 1);
  const finish = () => {
    floating.returnToOpener();
    setPosition(0);
    onFinished();
  };
  return { position, floating, isLast, back, forward, finish };
}

function FloatingGuidePortal({
  body,
  action,
  position,
  total,
  ip,
  isLast,
  onBack,
  onNext,
}: {
  body: HTMLElement | null;
  action: PortalAction;
  position: number;
  total: number;
  ip: string | null;
  isLast: boolean;
  onBack(): void;
  onNext(): void;
}) {
  if (body === null) return null;
  return createPortal(
    <section aria-label={GUIDE_TITLE} className="flex h-full flex-col gap-3 overflow-y-auto bg-overlay p-3 break-keep text-text">
      <PortalStep action={action} position={position} total={total} ip={ip} />
      <div className="mt-auto flex justify-between gap-2">
        <button type="button" className="btn" disabled={position === 0} onClick={onBack}>이전</button>
        <button type="button" className="btn-primary" onClick={onNext}>{isLast ? "키 입력하러 가기" : "다음"}</button>
      </div>
    </section>,
    body,
  );
}

export function FloatingPortalLink({ walk, portalUrl, ip, fallbackLabel, onFinished }: FloatingPortalLinkProps) {
  const { position, floating, isLast, back, forward, finish } = usePortalGuideSteps(walk, onFinished);
  if (!floating.available) {
    return (
      <a className="btn" href={portalUrl} target="_blank" rel="noopener noreferrer">
        {fallbackLabel} <ExternalLinkIcon size={14} />
      </a>
    );
  }
  return (
    <>
      <a className="btn" href={portalUrl} target="_blank" rel="noopener noreferrer" onClick={floating.open}>
        {floating.body === null ? "포털 열고 안내 띄우기" : "포털 다시 열기"} <ExternalLinkIcon size={14} />
      </a>
      <FloatingGuidePortal
        body={floating.body}
        action={walk[position]!}
        position={position}
        total={walk.length}
        ip={ip}
        isLast={isLast}
        onBack={back}
        onNext={isLast ? finish : forward}
      />
    </>
  );
}

export function PortalGuide({ walk, portalUrl, ip, onFinished }: PortalGuideProps) {
  const { position, floating, isLast, back, forward, finish } = usePortalGuideSteps(walk, onFinished);

  if (!floating.available) {
    return (
      <div className="flex flex-col gap-3">
        <a className="btn self-start" href={portalUrl} target="_blank" rel="noopener noreferrer">
          포털 열기 <ExternalLinkIcon size={14} />
        </a>
        <PortalStep action={walk[position]!} position={position} total={walk.length} ip={ip} />
        <div className="flex justify-between gap-2">
          <button type="button" className="btn" disabled={position === 0} onClick={back}>안내 되돌리기</button>
          <button type="button" className="btn" disabled={isLast} onClick={forward}>안내 넘기기</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <ol aria-label="포털에서 할 일" className="flex list-decimal flex-col gap-1 pl-4 text-m text-text-2">
        {stagesOf(walk).map((stage) => <li key={stage}>{stage}</li>)}
      </ol>
      <a className="btn self-start" href={portalUrl} target="_blank" rel="noopener noreferrer" onClick={floating.open}>
        {floating.body === null ? "포털 열고 안내 띄우기" : "포털 다시 열기"} <ExternalLinkIcon size={14} />
      </a>
      <p className="text-s text-text-2">
        {floating.body === null ? "포털 위에 작은 안내 창이 함께 뜹니다. 안내 창에는 키를 넣지 않습니다." : "안내 창이 떠 있습니다. 포털을 보면서 따라 하세요."}
      </p>
      <FloatingGuidePortal
        body={floating.body}
        action={walk[position]!}
        position={position}
        total={walk.length}
        ip={ip}
        isLast={isLast}
        onBack={back}
        onNext={isLast ? finish : forward}
      />
    </div>
  );
}

function PortalStep({ action, position, total, ip }: { action: PortalAction; position: number; total: number; ip: string | null }) {
  const { copiedText, copy } = useClipboardCopy();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-m font-semibold">{action.stage}</h4>
        <span className="num text-s text-text-3">{position + 1} / {total}</span>
      </div>
      <div data-theme="light" className="relative flex min-h-28 flex-wrap items-center justify-center gap-4 rounded-s bg-overlay p-4 text-text">
        {action.kind === "press"
          ? action.buttons.map((button) => <ButtonLikeness key={button.text} button={button} />)
          : <ButtonLikeness button={{ text: ip ?? "현재 나의 IP", look: "tab", row: action.tableName }} />}
        {action.kind === "press" && action.spot && <SpotMap spot={action.spot} />}
      </div>
      <p aria-live="polite" className="text-m">{action.instruction}</p>
      {action.kind === "compare_ip" && ip !== null && <IpCopyChip ip={ip} copied={copiedText === ip} onCopy={(value, clipboard) => void copy(value, clipboard)} />}
      {action.note && <p className="text-s text-text-2">{action.note}</p>}
      {action.warning && <p className="rounded-s bg-warning-soft px-2 py-1 text-s text-warning">{action.warning}</p>}
    </div>
  );
}

function ButtonLikeness({ button }: { button: PortalButton }) {
  return (
    <span className={`inline-flex min-h-[var(--ctl-l)] items-center gap-2 border bg-overlay px-4 text-m font-semibold outline-2 outline-offset-2 outline-warning ${LOOK[button.look]}`}>
      {button.row && <span className="text-s font-normal text-text-3">{button.row}</span>}
      {button.text}
    </span>
  );
}

function SpotMap({ spot }: { spot: PortalSpot }) {
  const { label, left, top } = SPOT[spot];
  return (
    <span role="img" aria-label={label} className="absolute right-2 bottom-2 h-8 w-12 rounded-s border border-text-3">
      <span className="absolute inset-x-0 top-1 border-t border-line-strong" />
      <span className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-round bg-warning" style={{ left, top }} />
    </span>
  );
}
