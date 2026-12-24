import type { ReactNode } from "react";

interface Props {
  readonly title: string;
  readonly meta?: ReactNode;
  readonly children: ReactNode;
}

export function SettingsGroup({ title, meta, children }: Props) {
  return (
    <div className="sys-group">
      <div className="sys-group-head">
        <h3>{title}</h3>
        {meta}
      </div>
      <div className="sys-group-body">{children}</div>
    </div>
  );
}

export function SettingsGroupTail({ children }: { readonly children: ReactNode }) {
  return (
    <div className="sys-group sys-group-tail">
      <div className="sys-group-body">{children}</div>
    </div>
  );
}
