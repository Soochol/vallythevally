import { Fragment, useEffect, useId, useState } from "react";
import { runBacktest } from "../../api/backtest";
import type { BacktestEquityPoint } from "../../api/generated/BacktestEquityPoint";
import { DialogFrame } from "../dialog/DialogParts";
import { keyParts } from "../hotkey-sheet/sheetRows";
import { Kbd } from "../ui/Kbd";
import { direction, formatPercent } from "./compare";
import { BACKTEST_KEYS } from "./keys";
import { GROUP_LABEL, isMinute, TEMPLATES, type Template, type TemplateGroup } from "./templates";
import { GUIDE_STEPS, trustGrade, type Check } from "./workbench";
import { CheckList } from "./Workbench";
import "./guides.css";

interface Preview {
  equity: BacktestEquityPoint[];
  total: number;
}

const settled = new Map<string, Preview | "invalid">();

const PREVIEW_SESSION = "template-gallery";

function usePreviews(busy: boolean): { settled: ReadonlyMap<string, Preview | "invalid">; failed: ReadonlySet<string> } {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [, setTick] = useState(0);
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const pending = TEMPLATES.filter((t) => !isMinute(t) && !settled.has(t.id));
    void (async () => {
      for (const template of pending) {
        if (controller.signal.aborted) return;
        try {
          const response = await runBacktest({ source: template.source, params: [], session: PREVIEW_SESSION }, controller.signal);
          settled.set(template.id, response.kind === "done" ? { equity: response.result.equity, total: response.result.metrics.totalReturn } : "invalid");
          setTick((n) => n + 1);
        } catch {
          if (controller.signal.aborted) return;
          setFailed((now) => new Set(now).add(template.id));
        }
      }
    })();
    return () => controller.abort();
  }, [busy]);
  return { settled, failed };
}

function Sparkline({ points }: { points: BacktestEquityPoint[] }) {
  const values = points.map((p) => p.equity);
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const line = values.map((v, i) => `${((i / Math.max(values.length - 1, 1)) * 100).toFixed(1)},${(30 - ((v - low) / span) * 30).toFixed(1)}`).join(" ");
  return (
    <svg className="bt-template-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function PreviewOf({ template, preview, failed, busy }: { template: Template; preview: Preview | "invalid" | undefined; failed: boolean; busy: boolean }) {
  if (isMinute(template)) return <span className="bt-muted">분봉은 고른 뒤 자료 탭에서 분봉을 받아 돌립니다.</span>;
  if (preview === "invalid" || (preview === undefined && failed)) return <span className="bt-muted">미리 돌리지 못했습니다. 다시 열면 다시 돌립니다.</span>;
  if (preview === undefined) return <span className="bt-muted">{busy ? "지금 코드의 계산이 끝나면 미리 돌립니다…" : "미리 돌리는 중…"}</span>;
  return (
    <>
      <Sparkline points={preview.equity} />
      <span className="bt-num" data-dir={direction(preview.total)}>
        총수익 {formatPercent(preview.total)}
      </span>
    </>
  );
}

export function TemplateGallery({ busy, onPick, onClose }: { busy: boolean; onPick: (template: Template) => void; onClose: () => void }) {
  const titleId = useId();
  const { settled: shown, failed } = usePreviews(busy);
  const groups = Object.keys(GROUP_LABEL) as TemplateGroup[];
  return (
    <DialogFrame solid panelClassName="dialog-raised bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(960px,calc(100vw-32px))] h-[min(760px,88dvh)]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>템플릿</h2>
        <span className="bt-muted">고르면 지금 코드를 바꾸고, 「되돌리기」로 돌아갈 수 있습니다.</span>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body">
        {groups.map((group) => (
          <section key={group} className="bt-template-group" aria-label={GROUP_LABEL[group]}>
            <h3>{GROUP_LABEL[group]}</h3>
            <ul className="bt-template-cards">
              {TEMPLATES.filter((t) => t.group === group).map((template) => (
                <li key={template.id} data-template={template.id}>
                  <button type="button" className="bt-template-card" onClick={() => onPick(template)} aria-label={`${template.name} 템플릿 쓰기`}>
                    <b>{template.name}</b>
                    <span>{template.summary}</span>
                    <span className="bt-template-functions">
                      {template.functions.map((name) => (
                        <code key={name}>{name}</code>
                      ))}
                    </span>
                    <span className="bt-template-preview">
                      <PreviewOf template={template} preview={shown.get(template.id)} failed={failed.has(template.id)} busy={busy} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </DialogFrame>
  );
}

export function TrustButton({ checks, onOpen }: { checks: Check[]; onOpen: () => void }) {
  const grade = trustGrade(checks);
  return (
    <button type="button" className="bt-tool bt-trust" data-grade={grade} onClick={onOpen} title="이 결과를 얼마나 믿을 수 있나">
      신뢰도 {grade}
    </button>
  );
}

export function TrustDialog({ checks, onClose }: { checks: Check[]; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame solid panelClassName="dialog-raised bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(640px,calc(100vw-32px))] max-h-[88dvh]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>이 결과를 얼마나 믿을 수 있나 · {trustGrade(checks)}</h2>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body">
        <CheckList checks={checks} />
      </div>
    </DialogFrame>
  );
}

export function KeySheet({ onGuide, onAllKeys, onClose }: { onGuide: () => void; onAllKeys: () => void; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame solid panelClassName="dialog-raised bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(560px,calc(100vw-32px))] max-h-[88dvh]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>백테스트 단축키</h2>
        <button type="button" className="bt-tool" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body">
        <ul className="bt-keys" aria-label="백테스트 단축키">
          {BACKTEST_KEYS.map((row) => (
            <li key={row.name}>
              <span>{row.name}</span>
              <span className="bt-keys-combo">
                {row.keys.map((label, i) => (
                  <Fragment key={label}>
                    {i > 0 && <span className="bt-muted">{row.keys.length === 2 && label.startsWith("Alt") ? "~" : "·"}</span>}
                    {keyParts(label).map((part) => (
                      <Kbd key={part}>{part}</Kbd>
                    ))}
                  </Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>
        <div className="bt-dialog-actions">
          <button type="button" className="bt-tool" onClick={onGuide}>
            처음 안내 다시 보기
          </button>
          <button type="button" className="bt-tool" onClick={onAllKeys}>
            전체 단축키
          </button>
        </div>
      </div>
    </DialogFrame>
  );
}

export function FirstGuide({ step, onStep, onClose }: { step: number; onStep: (step: number) => void; onClose: () => void }) {
  const current = GUIDE_STEPS[step];
  if (!current) return null;
  const last = step === GUIDE_STEPS.length - 1;
  return (
    <aside className="bt-guide" aria-label="처음 안내" data-target={current.target}>
      <span className="bt-num bt-muted">
        {step + 1} / {GUIDE_STEPS.length}
      </span>
      <b>{current.title}</b>
      <span>{current.text}</span>
      <span className="bt-guide-actions">
        {step > 0 && (
          <button type="button" className="bt-tool" onClick={() => onStep(step - 1)}>
            이전
          </button>
        )}
        <button type="button" className="bt-tool" onClick={() => (last ? onClose() : onStep(step + 1))}>
          {last ? "시작하기" : "다음"}
        </button>
        {!last && (
          <button type="button" className="bt-tool" onClick={onClose}>
            닫기
          </button>
        )}
      </span>
    </aside>
  );
}
