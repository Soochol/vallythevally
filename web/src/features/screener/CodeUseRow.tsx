import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { customParamKey, paramValue } from "../../chart/indicators/custom";
import { plainReason } from "../../lib/customCondition";
import type { WindowId } from "../../layout/kinds";
import type { ScriptIndicator } from "../../wasm/script/script.js";
import { useOpenInBacktest } from "../backtest-page/fromScreen/incoming";
import { Select } from "../menu/Select";
import { pathOfPage } from "../page-rail/pages";
import { NEEDS_BOOLEAN } from "./codeCondition";
import { findWithCode, savedCode, screenOfCode } from "./codeUse";

const UNSAVED = "지표 코드를 저장하지 못해 백테스트로 열지 않았습니다";

interface Props {
  readonly id: string;
  readonly name: string;
  readonly indicator: Pick<ScriptIndicator, "choices" | "unscreenable" | "params">;
  readonly params: Readonly<Record<string, number>>;
  readonly beside: WindowId;
  readonly searchable: boolean;
  readonly onLogin: (() => void) | null;
}

export function CodeUseRow({ id, name, indicator, params, beside, searchable, onLogin }: Props) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const backtest = useOpenInBacktest(() => navigate(pathOfPage("backtest")));
  const [pickedName, setPickedName] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const variables = indicator.choices.filter((choice) => choice.from === "variable" && choice.boolean);
  const output = variables.find((choice) => choice.name === pickedName) ?? variables.at(-1);
  if (indicator.unscreenable !== null) return <p className="ci-use">{plainReason(indicator.unscreenable)}</p>;
  if (!output) return <p className="ci-use">{NEEDS_BOOLEAN}</p>;

  const held = indicator.params.filter((param) => Object.hasOwn(params, customParamKey(param)));
  const code = { id, name, definition: { choices: indicator.choices }, params: Object.fromEntries(held.map((param) => [customParamKey(param), paramValue(param, params)])) };
  const signedIn = (run: () => Promise<void>) => () => (onLogin ? onLogin() : void run());
  const find = signedIn(() => findWithCode(client, beside, code, output));
  const test = signedIn(async () => {
    setUnsaved(false);
    const screen = screenOfCode(code, output);
    if (!screen) return;
    setSaving(true);
    const saved = await savedCode(id);
    if (!shown.current) return;
    setSaving(false);
    if (saved) await backtest.open(screen, { followsScreen: false });
    else setUnsaved(true);
  });
  const refused = unsaved ? [UNSAVED] : backtest.refusal?.reasons ?? [];

  return (
    <div className="ci-use" role="group" aria-label="만든 코드 쓰기">
      {variables.length > 1
        ? <Select<string> label="찾을 변수" className="ci-select" value={output.name} options={variables.map((choice) => ({ value: choice.name, label: choice.name }))} placement="top" onChange={setPickedName} />
        : <b>{output.name}</b>}
      <span>맞는 종목</span>
      <span className="ci-use-actions">
        {searchable && <button type="button" className="btn btn-sm" onClick={find}>조건검색에서 찾기</button>}
        <button type="button" className="btn btn-sm" disabled={saving || backtest.pending} onClick={test}>백테스트로 열기</button>
      </span>
      {refused.length > 0 && <p role="alert">{refused.join(" ")}</p>}
    </div>
  );
}
