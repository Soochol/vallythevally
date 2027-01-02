import { useState } from "react";
import { formatFlowWon } from "../etfModel";
import { plainWon } from "./etfText";
import { type RiverBranch, type RiverTarget, SIDE_NAME } from "./moneyRiver";
import { type FundShare, FUND_ROW, fundsOfTheme, type NarrowBranch, narrowBranches, type NarrowRow, ROW_GAP, ROW_LABEL } from "./narrowRiver";
import type { FlowSource } from "./riverTipModel";
import { isBusy, timesText, type UsualFlows } from "./usualFlow";

const STUB_WIDTH = 6;
const STREAM_WIDTH = 52;
const MIDDLE = (STUB_WIDTH + STREAM_WIDTH) / 2;
const MOST_FUNDS = 6;

function streamPath({ band, bandTop, stubTop, node }: NarrowRow, branch: NarrowBranch): string {
  const fromEnd = stubTop + (node.won / branch.won) * branch.stub;
  return `M${STUB_WIDTH} ${stubTop}C${MIDDLE} ${stubTop} ${MIDDLE} ${bandTop} ${STREAM_WIDTH} ${bandTop}V${bandTop + band}C${MIDDLE} ${bandTop + band} ${MIDDLE} ${fromEnd} ${STUB_WIDTH} ${fromEnd}Z`;
}

function ThemeFunds({ funds, onOpen }: { funds: readonly FundShare[]; onOpen: (target: RiverTarget, trigger: HTMLElement) => void }) {
  return (
    <ul className="eb-narrow-funds">
      {funds.map(({ code, name, won, domestic }) => {
        const text = <><span>{name}</span><b>{formatFlowWon(won, false)}</b></>;
        return (
          <li key={code} style={{ height: FUND_ROW }}>
            {domestic ? <button type="button" onClick={(event) => onOpen({ kind: "fund", code }, event.currentTarget)}>{text}</button> : <div>{text}</div>}
          </li>
        );
      })}
    </ul>
  );
}

function shownFunds(funds: readonly FundShare[]): readonly FundShare[] {
  if (funds.length <= MOST_FUNDS) return funds;
  const rest = funds.slice(MOST_FUNDS - 1);
  return [...funds.slice(0, MOST_FUNDS - 1), { code: "rest", name: `그 밖의 ETF ${rest.length}개`, won: rest.reduce((total, { won }) => total + won, 0), domestic: false }];
}

export function NarrowRiver({ branches, usual, source, onOpen }: { branches: readonly RiverBranch[]; usual: UsualFlows; source: FlowSource; onOpen: (target: RiverTarget, trigger: HTMLElement) => void }) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const opened = branches.flatMap((branch) => branch.nodes).find((node) => node.id === pickedId && !node.rest) ?? null;
  const funds = opened === null ? [] : shownFunds(fundsOfTheme(source.funds, opened.key, opened.side, source.span));
  return (
    <div className="eb-narrow" role="group" aria-label="투자자 돈이 묶음으로 들고 난 흐름">
      {narrowBranches(branches, opened?.id ?? null, funds.length).map((branch) => (
        <section key={branch.side} data-side={branch.side} aria-label={SIDE_NAME[branch.side]}>
          <p>{SIDE_NAME[branch.side]} <b>{formatFlowWon(branch.won, false)}</b></p>
          <div className="eb-narrow-plot" style={{ height: branch.height }}>
            <svg width={STREAM_WIDTH} height={branch.height} aria-hidden="true">
              {branch.rows.map((row) => <path key={row.node.id} d={streamPath(row, branch)} />)}
              <rect y={branch.stubTop} width={STUB_WIDTH} height={branch.stub} rx={2} />
            </svg>
            <ol>
              {branch.rows.map(({ node, band }) => {
                const flow = node.rest ? undefined : usual.get(node.id);
                const times = isBusy(flow) ? timesText(flow.times) : null;
                const text = (
                  <>
                    <span className="eb-narrow-label" style={{ height: ROW_LABEL }}>
                      <span>{node.name}</span>
                      {times !== null && <em>{times}</em>}
                      <b>{formatFlowWon(node.won, false)}</b>
                    </span>
                    <i style={{ height: band }} aria-hidden="true" />
                  </>
                );
                const open = node.id === opened?.id;
                const style = { height: ROW_LABEL + band + ROW_GAP };
                return (
                  <li key={node.id}>
                    {node.rest ? (
                      <div className="eb-narrow-row" style={style}>{text}</div>
                    ) : (
                      <button type="button" className="eb-narrow-row" style={style} aria-expanded={open} aria-label={`${node.name}, ${SIDE_NAME[node.side]} ${plainWon(node.won)}${times === null ? "" : `, 평소의 ${times}`}`} onClick={() => setPickedId(open ? null : node.id)}>
                        {text}
                      </button>
                    )}
                    {open && <ThemeFunds funds={funds} onOpen={onOpen} />}
                  </li>
                );
              })}
            </ol>
          </div>
        </section>
      ))}
    </div>
  );
}
