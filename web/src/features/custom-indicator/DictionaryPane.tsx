import { type ReactNode, type RefObject, useState } from "react";
import { adjustCodePanelLayout, DEFAULT_CODE_PANEL_LAYOUT, keepCodePanelLayout, useCodePanelLayout } from "../../persist/codePanelLayout";
import { CODE_SPLIT_MIN } from "../code-panel/codeSplit";
import { useElementSize } from "../workspace/size";
import { SplitHandle } from "./SplitHandle";

const MIN_CODE_WIDTH = 300;
const MIN_DICTIONARY_WIDTH = 200;

export interface DictionaryPlace {
  readonly open: boolean;
  readonly stacked: boolean;
  toggle(): void;
}

export function useDictionaryPlace(body: RefObject<HTMLElement | null>, startsOpen: boolean): DictionaryPlace {
  const bodyWidth = useElementSize(body)?.w ?? 0;
  const stacked = bodyWidth > 0 && bodyWidth < CODE_SPLIT_MIN.panel;
  const [stackedOpen, setStackedOpen] = useState(false);
  const keptOpen = useCodePanelLayout((s) => s.dictionaryOpen) ?? startsOpen;
  const open = stacked ? stackedOpen : keptOpen;
  return {
    open,
    stacked,
    toggle() {
      if (stacked) setStackedOpen(!open);
      else keepCodePanelLayout({ dictionaryOpen: !open });
    },
  };
}

export function DictionaryPane({ body, stacked, children }: { readonly body: RefObject<HTMLElement | null>; readonly stacked: boolean; readonly children: ReactNode }) {
  const width = useCodePanelLayout((s) => s.dictionaryWidth);
  return (
    <>
      {!stacked && <SplitHandle
        label="코드와 함수 사전 경계"
        value={width}
        grows="left"
        measure={() => {
          const pane = body.current?.querySelector(".ci-dictionary");
          if (!body.current || !pane) return null;
          return { size: pane.getBoundingClientRect().width, min: MIN_DICTIONARY_WIDTH, max: Math.max(MIN_DICTIONARY_WIDTH, body.current.clientWidth - MIN_CODE_WIDTH) };
        }}
        onSize={(size) => adjustCodePanelLayout({ dictionaryWidth: size })}
        onReset={() => adjustCodePanelLayout({ dictionaryWidth: DEFAULT_CODE_PANEL_LAYOUT.dictionaryWidth })}
      />}
      <div className="ci-dictionary" style={stacked ? undefined : { width }}>{children}</div>
    </>
  );
}
