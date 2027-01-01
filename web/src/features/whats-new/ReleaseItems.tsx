import { useNavigate } from "react-router";
import { type ReleaseItem, releaseImageUrl } from "../../api/releaseNotes";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { itemsByKind } from "./releaseModel";
import { releaseIcon, type ReleasePlace, releasePlace } from "./places";
import "./whats-new.css";

export function ReleasePicture({ item, large = false }: { readonly item: ReleaseItem; readonly large?: boolean }) {
  const PlaceIcon = releaseIcon(item.place);
  return (
    <span className="release-picture" data-large={large ? "" : undefined} aria-hidden="true">
      {item.imageId === null ? <PlaceIcon size={large ? 64 : 20} /> : <img src={releaseImageUrl(item.imageId)} alt="" />}
    </span>
  );
}

interface RowsProps {
  readonly items: readonly ReleaseItem[];
  readonly still?: boolean;
  onLeave?(place: ReleasePlace): void;
}

export function ReleaseRows({ items, still = false, onLeave }: RowsProps) {
  const navigate = useNavigate();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  return (
    <ul className="release-rows">
      {items.map((item, index) => {
        const place = releasePlace(item.place);
        const words = (
          <>
            <ReleasePicture item={item} />
            <span className="release-words">
              <b>{item.title}</b>
              {item.body !== "" && <span>{item.body}</span>}
            </span>
          </>
        );
        const opens = !still && place !== null && (desktop || !place.desktopOnly);
        return (
          <li key={`${index}-${item.title}`}>
            {opens ? (
              <button type="button" className="release-row" onClick={() => { onLeave?.(place); place.open(navigate); }}>
                {words}
                <span className="release-go">열기</span>
              </button>
            ) : (
              <div className="release-row">{words}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ReleaseGroups({ items, onLeave }: Omit<RowsProps, "still">) {
  return itemsByKind(items).map((group) => (
    <section key={group.label} aria-label={group.label} className="release-group">
      <h4>{group.label}</h4>
      <ReleaseRows items={group.items} onLeave={onLeave} />
    </section>
  ));
}
