import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import type { StockBusinessPart } from "../../api/generated/StockBusinessPart";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { useElementSize } from "../heatmap-page/useElementSize";
import { partNotes, shareText } from "./businessModel";
import { guidePath, labelRoom, layMix, mixHeight } from "./mixLines";

const BAR = 10;
const LEAST_HEIGHT = 200;
const LINE_ROOM = 44;

interface Measured {
  readonly key: string;
  readonly widths: readonly number[];
  readonly heights: readonly number[];
}

export function BusinessMix({ parts }: { readonly parts: readonly StockBusinessPart[] }) {
  const isPhone = useMediaQuery(PHONE_QUERY);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { w: width } = useElementSize(box);
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const key = `${isPhone} ${width}`;
  useLayoutEffect(() => {
    if (width === 0 || list.current === null) return;
    const sizes = [...list.current.children].map((label) => label.getBoundingClientRect());
    setMeasured({ key, widths: sizes.map((size) => Math.ceil(size.width)), heights: sizes.map((size) => Math.ceil(size.height)) });
  }, [key, width, parts]);

  const sizes = measured !== null && measured.key === key && measured.widths.length === parts.length ? measured : null;
  const direction = isPhone ? "down" : "across";
  const room = isPhone ? mixHeight(sizes?.heights ?? [], LEAST_HEIGHT) : width;
  const layout = sizes === null ? null : layMix(parts.map(({ share }) => share), isPhone ? sizes.heights : sizes.widths, room, direction);
  const drop = layout?.drop ?? 0;
  const labelTop = BAR + drop + 4;
  const height = sizes === null ? undefined : isPhone ? room : labelTop + Math.max(...sizes.heights);
  const pieceStyle = (index: number): CSSProperties => {
    const { start, size } = layout!.pieces[index]!;
    return isPhone ? { top: start, height: size, width: BAR } : { left: start, width: size, height: BAR };
  };
  const labelStyle = (index: number): CSSProperties => {
    if (isPhone) return { left: LINE_ROOM, right: 0, top: layout?.pieces[index]!.label };
    return { maxWidth: labelRoom(width, parts.length), left: layout?.pieces[index]!.label, top: labelTop };
  };
  const pointed = (index: number) => ({
    "data-dim": hot !== null && hot !== index,
    onPointerEnter: () => setHot(index),
    onPointerLeave: () => setHot(null),
  });
  return (
    <div ref={box} className="stock-mix" data-ready={layout !== null} style={{ height }}>
      {layout !== null && (
        <div aria-hidden="true">
          {parts.map(({ name }, index) => <i key={name} data-rank={index} style={pieceStyle(index)} {...pointed(index)} />)}
          <svg style={isPhone ? { left: BAR } : { top: BAR }}>
            {layout.pieces.map((piece, index) => <path key={parts[index]!.name} d={guidePath(piece, drop, direction)} data-dim={hot !== null && hot !== index} />)}
          </svg>
        </div>
      )}
      <ul ref={list}>
        {parts.map((part, index) => (
          <li key={part.name} style={labelStyle(index)} {...pointed(index)}>
            <p>{part.name} <b>{shareText(part.share)}</b></p>
            {partNotes(part).map((note) => <p key={note} className="stock-note">{note}</p>)}
          </li>
        ))}
      </ul>
    </div>
  );
}
