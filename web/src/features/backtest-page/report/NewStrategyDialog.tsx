import { useId, useMemo, useRef, useState } from "react";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { DialogFrame } from "../../../ui/DialogParts";
import { CloseIcon } from "../../../ui/icons";
import { CategoryNav } from "../../overlay/CategoryNav";
import { useCategoryScroll } from "../../overlay/categoryScroll";
import { ScreenPicker } from "../fromScreen/ScreenPicker";
import { EXAMPLES, interpret } from "../offline";
import { GROUP_LABEL, PHASE2_TEMPLATES, TEMPLATES, type TemplateGroup } from "../templates";
import { BLANK_SOURCE } from "./blankStrategy";

const SCREENS_CATEGORY = "조건검색";
const GROUPS = Object.keys(GROUP_LABEL) as TemplateGroup[];
const CATEGORIES = [SCREENS_CATEGORY, ...GROUPS.map((group) => GROUP_LABEL[group])];
const ALL_CATEGORIES: ReadonlySet<string> = new Set(CATEGORIES);

interface Props {
  analyze: ((source: string) => ScriptAnalysis) | null;
  onPick: (source: string) => void;
  onSay: (sentence: string) => void;
  onWriteCode: (source: string) => void;
  onClose: () => void;
}

export function NewStrategyDialog({ analyze, onPick, onSay, onWriteCode, onClose }: Props) {
  const titleId = useId();
  const [sentence, setSentence] = useState("");
  const read = useMemo(() => (sentence.trim() === "" ? null : interpret(sentence, "", "new")), [sentence]);
  const preview = useMemo(() => {
    if (!read?.ok || !analyze) return null;
    const analysis = analyze(read.source);
    return analysis.ok ? analysis.summary.filter((line) => !line.text.startsWith("「")) : null;
  }, [read, analyze]);
  const start = () => {
    if (!read) return;
    if (read.ok) onPick(read.source);
    else onSay(sentence);
  };
  const field = useRef<HTMLInputElement>(null);
  const scroll = useCategoryScroll(SCREENS_CATEGORY);
  return (
    <DialogFrame solid panelClassName="bt-dialog cat-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(760px,calc(100vw-32px))] h-[min(640px,88dvh)]">
      <h2 id={titleId} className="sr-only">새 전략</h2>
      <form
        className="drop-search-head"
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
      >
        <label className="drop-search">
          <input ref={field} autoFocus aria-label="새 전략을 말로 쓰기" placeholder="언제 사고 언제 팔지 적으세요" autoComplete="off" value={sentence} onChange={(event) => setSentence(event.target.value)} />
        </label>
        <button type="submit" className="btn-primary" disabled={read === null}>
          이 전략으로 시작
        </button>
        <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
          <CloseIcon />
        </button>
      </form>
      <div className="bt-new-examples" role="group" aria-label="새 전략 예시 문장">
        {EXAMPLES.slice(0, 3).map((example) => (
          <button key={example} type="button" className="bt-example" onClick={() => setSentence(example)}>
            {example}
          </button>
        ))}
      </div>
      <div className="bt-new-preview" aria-live="polite">
        {read === null ? null : preview ? (
          <ul aria-label="이렇게 읽었습니다">
            {preview.map((line, index) => (
              <li key={index}>{line.text}</li>
            ))}
          </ul>
        ) : read.ok ? (
          <p>{read.understood.join(", ")}</p>
        ) : (
          <p>아직 다 읽지 못했습니다: {read.unread.join(", ")}. 시작하면 AI에게도 물어봅니다.</p>
        )}
      </div>
      <div className="cat-dialog-body">
        <CategoryNav label="새 전략 묶음" names={CATEGORIES} found={ALL_CATEGORIES} scroll={scroll} onJump={() => field.current?.focus({ preventScroll: true })} />
        <div ref={scroll.list} className="cat-dialog-list" {...scroll.follow}>
          <div data-category={SCREENS_CATEGORY}>
            <ScreenPicker onOpened={onClose} />
          </div>
          <section aria-label="예시에서 고르기">
            {GROUPS.map((group) => (
              <section key={group} className="bt-template-group" aria-label={GROUP_LABEL[group]} data-category={GROUP_LABEL[group]}>
                <h3 className="drop-list-label">{GROUP_LABEL[group]}</h3>
                <ul>
                  {TEMPLATES.filter((template) => template.group === group).map((template) => (
                    <li key={template.id} data-template={template.id}>
                      <button type="button" className="drop-list-row" aria-label={`${template.name} 템플릿 쓰기`} title={template.summary} onClick={() => onPick(template.source)}>
                        <b>{template.name}</b>
                        <span>{template.summary}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            <p className="drop-list-note">아직 쓸 수 없는 예시: {PHASE2_TEMPLATES.map((upcoming) => upcoming.name).join(", ")}</p>
          </section>
        </div>
      </div>
      <div className="drop-foot">
        <span className="drop-foot-note">지금 전략은 되돌리기로 돌아옵니다</span>
        <button type="button" className="btn" onClick={() => onWriteCode(BLANK_SOURCE)}>
          짧은 코드에서 시작
        </button>
      </div>
    </DialogFrame>
  );
}
