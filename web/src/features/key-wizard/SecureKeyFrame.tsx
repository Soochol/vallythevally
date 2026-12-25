import type { ReactNode } from "react";
import { Icon } from "../../ui/icons";

export function SecureKeyFrame({ origin, place, visible, below, title = "키 전용 보안 칸", children }: { origin: string; place: string; visible: boolean; below: boolean; title?: string; children: ReactNode }) {
  return (
    <div className={visible ? `flex flex-col gap-2 rounded-m border border-dashed border-warning bg-overlay p-3 ${below ? "order-last" : ""}` : "hidden"}>
      <div className="flex flex-wrap items-start gap-x-3">
        <strong className="flex flex-1 items-center gap-1 text-s font-semibold text-text phone:min-h-11">
          <Icon size={16} aria-hidden="true">
            <rect x="5" y="11" width="14" height="9" rx="1" />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          </Icon>
          {title}
        </strong>
        <details className="text-xs text-text-3 open:basis-full">
          <summary className="flex cursor-pointer list-none items-center justify-end hover:text-text phone:min-h-11 phone:min-w-11">자세히</summary>
          <p className="mt-1 break-all">
            이 칸은 <span className="font-mono">{origin}</span>에서 따로 열립니다.
          </p>
        </details>
      </div>
      <p className="text-xs text-text-2">이 칸의 내용은 리트레이딩 화면이 읽지 못하고 {place}에만 보관됩니다.</p>
      {children}
    </div>
  );
}
