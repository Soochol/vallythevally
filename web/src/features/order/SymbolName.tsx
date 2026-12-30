import { toward } from "../../lib/josa";

export type GoToSymbol = (target: { code: string; name: string }) => void;

export function SymbolName({ code, name, title, goTo }: { code: string; name: string; title?: string; goTo: GoToSymbol }) {
  return <button type="button" className="od-name od-symbol" data-symbol-card={code} aria-label={`${toward(name)} 이동`} title={title} onClick={() => goTo({ code, name })}>{name}</button>;
}
