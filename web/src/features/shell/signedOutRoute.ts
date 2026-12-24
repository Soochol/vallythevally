import { pageOfPath } from "../page-rail/pages";

export type SignedOutView =
  | { readonly kind: "redirect"; readonly to: "/" }
  | { readonly kind: "home" };

export function resolveSignedOutView(input: {
  readonly pathname: string;
  readonly signedOutRedirect: boolean;
}): SignedOutView {
  if (input.signedOutRedirect || pageOfPath(input.pathname) !== "home") {
    return { kind: "redirect", to: "/" };
  }
  return { kind: "home" };
}
