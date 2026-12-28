import { useLayoutEffect, useRef, useState } from "react";
import { keepCodePanelLayout } from "../../persist/codePanelLayout";
import { CheckIcon, ChevronIcon, CloseIcon, GlyphIcon, MoreIcon, UndoIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { MenuGlyph } from "../menu/MenuGlyph";
import { TextButton } from "../ui/WindowRows";
import type { IndicatorEditorProps } from "./IndicatorEditor";
import { MAX_DESCRIPTION_CHARS, MAX_NAME_CHARS } from "./panelSession";
import { saveLabel, saveText } from "./saveStatus";

const COPIED_CODE_MS = 2000;

export interface EditorHeadProps extends Pick<IndicatorEditorProps,
  "name" | "onRename" | "base" | "description" | "onDescribe" | "view" | "copied" | "onRetry" | "onLogin" | "restore" | "canUndo" | "onUndo"
  | "onCopy" | "chart" | "removal" | "removed" | "source" | "loading" | "onLoading" | "load" | "onClose"> {
  readonly dictionaryOpen: boolean;
}

function useCopiedCode(source: string): { readonly said: string | null; copy(): void } {
  const [said, setSaid] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), COPIED_CODE_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setSaid("코드를 복사했습니다");
    } catch {
      setSaid("코드를 복사하지 못했습니다");
    }
  };
  return { said, copy: () => void copy() };
}

function removalHint(conditions: number): string {
  return conditions === 0 ? "내 지표에서 없앱니다" : `조건검색 조건 ${conditions}개가 이 지표를 씁니다`;
}

export function EditorHead(props: EditorHeadProps) {
  const { name, base, view, description, dictionaryOpen, chart, removal, removed, restore } = props;
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftDescription, setDraftDescription] = useState<string | null>(null);
  const [describing, setDescribing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const loadButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const about = useRef<HTMLInputElement>(null);
  const copiedCode = useCopiedCode(props.source);

  useLayoutEffect(() => {
    if (describing) about.current?.focus();
  }, [describing]);

  const say = (text: string) => (props.copied ? `복사본을 만들었습니다 · ${text}` : text);
  const notice = copiedCode.said ?? (removed && `‘${removed.name}’ 지움`);
  const shown = notice ?? say(saveLabel(view));
  const inline = notice === null && !props.copied && (view.kind === "account" || view.kind === "saving" || view.kind === "broken");

  const making: MenuItem[] = [
    ...(base ? [] : [{ kind: "action", label: description === "" ? "설명 적기" : "설명 고치기", icon: <MenuGlyph name="pen" />, onSelect: () => setDescribing(true) } satisfies MenuItem]),
    ...(props.onCopy ? [{ kind: "action", label: "복사본 만들기", icon: <MenuGlyph name="copy" />, onSelect: props.onCopy } satisfies MenuItem] : []),
    { kind: "action", label: "코드 전체 복사", icon: <GlyphIcon name="code" />, disabled: props.source.trim() === "", onSelect: copiedCode.copy },
  ];
  const undoing: MenuItem[] = [
    ...(restore ? [{ kind: "action", label: "처음 코드로", icon: <MenuGlyph name="undo" />, hint: restore.changed ? "고친 코드를 버립니다" : undefined, disabled: !restore.changed, onSelect: restore.run } satisfies MenuItem] : []),
    ...(chart?.on ? [{ kind: "action", label: "이 차트에서 빼기", icon: <GlyphIcon name="off" />, hint: base ? undefined : "내 지표에는 남습니다", onSelect: chart.toggle } satisfies MenuItem] : []),
    ...(chart && !chart.on ? [{ kind: "action", label: "이 차트에 넣기", icon: <GlyphIcon name="eye" />, onSelect: chart.toggle } satisfies MenuItem] : []),
  ];
  const removing: MenuItem[] = removal ? [{ kind: "action", label: "지우기", icon: <MenuGlyph name="trash" />, hint: removalHint(removal.conditions), danger: true, onSelect: removal.run }] : [];
  const more = [making, undoing, removing].filter((group) => group.length > 0).flatMap((group, index): MenuItem[] => (index === 0 ? group : [{ kind: "separator" }, ...group]));

  return (
    <>
      <header className="ci-head">
        <div className="ci-head-line">
          <div className="ci-name">
            {base ? <><span className="ci-title" title={base.about} data-hover-tooltip="">{base.label}</span><span className="win-tag">기본 지표</span></> : (
              <input
                className="ci-title"
                aria-label="지표 이름"
                maxLength={MAX_NAME_CHARS}
                value={draftName ?? name}
                onChange={(event) => {
                  setDraftName(event.target.value);
                  if (event.target.value.trim() !== "") props.onRename(event.target.value);
                }}
                onBlur={() => setDraftName(null)}
              />
            )}
          </div>
          {!base && (describing || draftDescription !== null || description !== "") && (
            <input
              ref={about}
              className="ci-about"
              aria-label="지표 설명"
              maxLength={MAX_DESCRIPTION_CHARS}
              placeholder="설명 적기"
              value={draftDescription ?? description}
              onChange={(event) => {
                setDraftDescription(event.target.value);
                props.onDescribe(event.target.value);
              }}
              onBlur={() => {
                setDraftDescription(null);
                setDescribing(false);
              }}
            />
          )}
          <div className="ci-status" data-inline={inline ? "" : undefined}>
            {inline && view.kind === "account" && <CheckIcon size={14} />}
            <span className="ci-saved" data-state={view.kind} role="status" title={notice ?? say(saveText(view))} data-hover-tooltip="">{shown}</span>
            {removed && <button type="button" className="btn btn-sm" aria-label="지운 지표 되돌리기" onClick={removed.restore}>되돌리기</button>}
            {view.kind === "failed" && <button type="button" className="btn btn-sm" onClick={props.onRetry}>다시 시도</button>}
            {props.onLogin && <button type="button" className="btn btn-sm" onClick={props.onLogin}>로그인하고 저장</button>}
          </div>
          <span className="ci-head-actions" data-icon-tooltips="">
            <button type="button" className="icon-btn" aria-label="되돌리기" title="되돌리기" disabled={!props.canUndo} onClick={props.onUndo}><UndoIcon /></button>
            <TextButton ref={loadButton} expanded={props.loading} aria-haspopup="dialog" onClick={() => props.onLoading(!props.loading)}>불러오기<ChevronIcon /></TextButton>
            <TextButton pressed={dictionaryOpen} onClick={() => keepCodePanelLayout({ dictionaryOpen: !dictionaryOpen })}>함수 사전</TextButton>
            <button ref={moreButton} type="button" className="icon-btn" aria-label="더 보기" title="더 보기" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><MoreIcon /></button>
            <button type="button" className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={props.onClose}><CloseIcon size={14} /></button>
          </span>
        </div>
      </header>
      {props.loading && props.load(loadButton)}
      {moreOpen && <Menu label="더 보기" className="ci-more" items={more} root={moreButton} onClose={() => setMoreOpen(false)} />}
    </>
  );
}
