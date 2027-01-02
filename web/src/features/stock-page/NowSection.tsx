import type { StockStory } from "../../api/generated/StockStory";
import { normalizeDay } from "../../journal/historyPlan";
import { useTodayKst } from "../replay-fills/useReplayFills";
import { type AfterSpan, answerOf, whenText } from "./afterModel";
import { type FigureKey, periodName, type Reason, ROW_NAMES } from "./figuresModel";
import type { Announcement } from "./sceneModel";
import { dayName, type QuarterValue } from "./stockPageModel";
import { StorySources } from "./StorySources";

interface Props {
  readonly story: StockStory;
  readonly told: QuarterValue | undefined;
  readonly reasons: readonly Reason[];
  readonly onPick: (figure: FigureKey) => void;
}

export function NowSection({ story, told, reasons, onPick }: Props) {
  if (story.why === null) return null;
  return (
    <section className="page-section stock-section" aria-label="지금은 왜 이런가">
      <h2 className="page-section-title">지금은 왜 이런가</h2>
      <p className="stock-lead">{story.why}</p>
      {told !== undefined && reasons.length > 0 && (
        <>
          <div className="stock-why">
            {reasons.map(({ key, before, now, note }) => (
              <button key={key} type="button" onClick={() => onPick(key)}>
                <span>{ROW_NAMES[key]}</span>
                <b><small>{before} → </small>{now}</b>
                <span className="stock-note">{note}</span>
              </button>
            ))}
          </div>
          <p className="stock-note">1년 전과 {periodName(told)}를 견줍니다. 누르면 아래 기본적 지표가 그 숫자로 바뀝니다</p>
        </>
      )}
    </section>
  );
}

interface OpenQuestionsProps {
  readonly story: StockStory;
  readonly span: AfterSpan;
  readonly announcements: readonly Announcement[];
}

export function OpenQuestions({ story, span, announcements }: OpenQuestionsProps) {
  const today = normalizeDay(useTodayKst());
  if (story.questions.length === 0) return null;
  const asked = story.questions.map((question) => ({ question, answer: answerOf(question, span, announcements) }));
  return (
    <section className="page-section stock-section" aria-label="아직 정해지지 않은 것">
      <h2 className="page-section-title">아직 정해지지 않은 것</h2>
      <ul className="stock-open">
        {asked.toSorted((a, b) => Number(b.answer !== null) - Number(a.answer !== null)).map(({ question, answer }) => (
          <li key={question.title}>
            <div>
              <h3 className="page-part-title">{question.title}</h3>
              <p className="stock-note" data-strong={answer !== null || undefined}>{answer === null ? whenText(question, span, announcements, today) : `${dayName(answer.date)}에 답이 나왔습니다`}</p>
              <StorySources story={story} ids={question.sources} />
            </div>
            {answer === null ? (
              <dl>
                <div><dt>확인된 것</dt><dd>{question.known}</dd></div>
                <div><dt>아직 모르는 것</dt><dd>{question.unknown}</dd></div>
              </dl>
            ) : (
              <dl>
                <div><dt>나온 답</dt><dd data-strong>{answer.text}</dd></div>
                <div data-past><dt>글을 쓸 때</dt><dd>{question.unknown}</dd></div>
              </dl>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
