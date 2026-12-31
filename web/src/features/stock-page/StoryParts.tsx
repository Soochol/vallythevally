import type { StockStory } from "../../api/generated/StockStory";
import type { StockStoryPoint } from "../../api/generated/StockStoryPoint";
import { datedSources, storyDirection } from "./stockPageModel";
import { StorySources } from "./StorySources";

interface ReasonsProps {
  readonly story: StockStory;
  readonly picked: StockStoryPoint | null;
  readonly onPick: (point: StockStoryPoint) => void;
}

function Reason({ story, point, picked, onPick }: ReasonsProps & { readonly point: StockStoryPoint }) {
  const canPick = datedSources(story, point).length > 0;
  const body = (
    <>
      <span className="stock-reason-title"><b>{point.title}</b><small>{point.status}</small></span>
      <span className="stock-reason-text">{point.text}</span>
    </>
  );
  return (
    <li className="stock-reason" data-picked={picked === point ? "" : undefined}>
      {canPick ? <button type="button" aria-pressed={picked === point} onClick={() => onPick(point)}>{body}</button> : <div>{body}</div>}
      <StorySources story={story} ids={point.sources} />
    </li>
  );
}

export function StoryReasons(props: ReasonsProps) {
  const { story } = props;
  const sides = [
    { name: "받쳐 주는 점", tone: "up", points: story.up },
    { name: "걸리는 점", tone: "down", points: story.down },
  ];
  const ordered = (storyDirection(story.type) === "down" ? sides.toReversed() : sides).filter(({ points }) => points.length > 0);
  if (ordered.length === 0) return null;
  return (
    <section className="page-section stock-section" aria-label={ordered.map(({ name }) => name).join("과 ")}>
      <div className="stock-two">
        {ordered.map(({ name, tone, points }) => (
          <div key={name}>
            <h2 className="page-section-title" data-tone={tone}>{name}</h2>
            <ul className="stock-reasons">{points.map((point) => <Reason key={point.title} {...props} point={point} />)}</ul>
          </div>
        ))}
      </div>
    </section>
  );
}

export function StoryNext({ story }: { readonly story: StockStory }) {
  if (story.watch.length === 0 && story.breaks.length === 0) return null;
  return (
    <section className="page-section stock-section" aria-label="다음에 확인할 것">
      {story.watch.length > 0 && (
        <>
          <h2 className="page-section-title">다음에 확인할 것</h2>
          <ul className="stock-watch">
            {story.watch.map(({ when, title, text, sources }) => (
              <li key={title}>
                <time>{when}</time>
                <h3 className="page-part-title">{title}</h3>
                <p>{text}</p>
                <StorySources story={story} ids={sources} />
              </li>
            ))}
          </ul>
        </>
      )}
      {story.breaks.length > 0 && (
        <div className="stock-breaks">
          <h3 className="page-part-title">이 이야기가 깨지는 때</h3>
          <ul>{story.breaks.map((text) => <li key={text}>{text}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
