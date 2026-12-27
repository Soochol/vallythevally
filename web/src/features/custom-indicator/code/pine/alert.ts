import type { Expr } from "../expression";
import { MAX_ALERTS, quoted } from "../plots";
import type { PinePair } from "./call";
import { stringValue } from "./input";
import { informs, refuse } from "./operand";
import type { CallNode } from "./statement";
import type { MovedLine } from "./statements";
import { bindCall, type PineEnv } from "./translate";

export const ALERT_CONDITION = "alertcondition";

const SHAPE: PinePair = { ours: "alert", differs: null, params: ["condition", "title", "message"] };
const MESSAGE_LEFT = informs("알림 메시지는 옮기지 않았습니다");

export interface Alerted {
  readonly line: MovedLine;
  readonly label: string;
}

function titleOf(node: Expr | null): string {
  if (!node) return refuse("제목이 없는 알림 조건은 옮길 수 없습니다");
  const title = stringValue(node) ?? refuse("알림 조건의 제목은 따옴표로 적은 것만 옮길 수 있습니다");
  return title.replace(/\s+/g, " ").trim() || refuse("제목이 없는 알림 조건은 옮길 수 없습니다");
}

export function alerted(node: CallNode, env: PineEnv, taken: ReadonlySet<string>): Alerted {
  const call = bindCall(SHAPE, ALERT_CONDITION, node.args, env);
  const label = titleOf(call.expr("title"));
  if (taken.has(label)) refuse("제목이 같은 알림이 이미 있어 옮길 수 없습니다");
  if (taken.size >= MAX_ALERTS) refuse(`알림은 ${MAX_ALERTS}개까지 만듭니다`);
  if (!call.has("condition")) refuse("조건이 없는 알림은 옮길 수 없습니다");
  const condition = call.value("condition");
  if (condition.type !== "bool") refuse("조건이 아닌 값의 알림은 옮길 수 없습니다");
  const message = call.expr("message");
  const notes = message && stringValue(message) !== "" ? [...condition.notes, MESSAGE_LEFT] : condition.notes;
  return { line: { code: `alert(${condition.text}, ${quoted(label)})`, notes }, label };
}
