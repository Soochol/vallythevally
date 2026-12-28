import { Fragment, useRef, useState } from "react";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { Popover } from "../../../ui/Popover";
import type { ConditionRow } from "./ruleSentence";

export interface CodeReader {
  source: string;
  explain: (row: ConditionRow) => string | null;
  onOpenCode: (at: { line: number; col: number }) => void;
}

const spanOf = (lines: number[]) => (lines.length === 1 ? `코드 ${lines[0]}번째 줄` : `코드 ${lines.length}줄`);

function CodeLines({ source, lines }: { source: string; lines: number[] }) {
  const written = source.split("\n");
  return (
    <pre className="bt-code-lines" aria-label="코드 줄">
      {lines.map((line, at) => (
        <Fragment key={line}>
          {at > 0 && line > lines[at - 1]! + 1 && <span className="bt-code-gap">⋯</span>}
          <span data-line={line}>
            <b>{line}</b>
            {written[line - 1]}
          </span>
        </Fragment>
      ))}
    </pre>
  );
}

export function CodeCondition({ row, reader }: { row: ConditionRow; reader: CodeReader }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const explained = open ? reader.explain(row) : null;
  const code = (
    <button ref={anchor} type="button" className="bt-code-condition" title={row.code} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
      {row.shown}
    </button>
  );
  return (
    <>
      {row.lead ? (
        <span className="bt-condition-text">
          {row.lead} {code}
        </span>
      ) : (
        code
      )}
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label="조건 코드" className="bt-code-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: "조건 코드", aside: <span className="bt-muted bt-num">{spanOf(row.lines)}</span>, onClose: () => setOpen(false) }}>
            <div className="bt-code-body">
              {explained && <p>{explained}</p>}
              <CodeLines source={reader.source} lines={row.lines} />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setOpen(false);
                  reader.onOpenCode(row.at);
                }}
              >
                전략 코드에서 고치기
              </button>
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
