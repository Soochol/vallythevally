import { pageOfPath } from "../page-rail/pages";

export type SignedOutView =
  | { readonly kind: "landing" }
  | { readonly kind: "redirect"; readonly to: "/" | "/home" }
  | { readonly kind: "home" };

export function resolveSignedOutView(input: {
  readonly desktop: boolean;
  readonly pathname: string;
  readonly signedOutRedirect: boolean;
}): SignedOutView {
  if (!input.desktop) {
    return input.signedOutRedirect ? { kind: "redirect", to: "/" } : { kind: "landing" };
  }
  if (input.signedOutRedirect || pageOfPath(input.pathname) !== "home") {
    return { kind: "redirect", to: "/home" };
  }
  return { kind: "home" };
}
