import type { HTMLAttributes } from "react";

export function Kbd({ className = "", variant, ...rest }: HTMLAttributes<HTMLElement> & { variant?: "box" }) {
  return <kbd {...rest} data-variant={variant} className={`ui-kbd ${className}`.trim()} />;
}
