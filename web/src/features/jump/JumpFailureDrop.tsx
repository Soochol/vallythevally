import { Fragment } from "react";
import type { WindowId } from "../../layout/kinds";
import { useJumpFailureText } from "../../stores/jumpFailure";
import "./jumpFailureDrop.css";

export function JumpFailureDrop({ cellId }: { readonly cellId: WindowId }) {
  const text = useJumpFailureText(cellId);
  if (text === null) return null;
  return (
    <div className="jump-failure-place" aria-hidden="true">
      <p key={text} className="jump-failure" data-testid="jump-failure">
        {text.split(" · ").map((part, index) => (
          <Fragment key={part}>
            {index > 0 && <span className="jump-failure-dot"> · </span>}
            <span className="jump-failure-part">{part}</span>
          </Fragment>
        ))}
      </p>
    </div>
  );
}
