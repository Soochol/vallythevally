import type { VisitorAccess } from "../../api/generated/contract/VisitorAccess";
import { pageOfPath, type PageId } from "../page-rail/pages";

export type FrontPageId = Extract<PageId, "home" | "calendar">;

export type SignedOutView =
  | { readonly kind: "redirect"; readonly to: "/" }
  | { readonly kind: "page"; readonly page: FrontPageId }
  | { readonly kind: "workspace" };

export function resolveSignedOutView(input: {
  readonly pathname: string;
  readonly signedOutRedirect: boolean;
  readonly desktop: boolean;
  readonly visitorAccess: VisitorAccess;
}): SignedOutView {
  const page = input.signedOutRedirect ? null : pageOfPath(input.pathname);
  if (page === "home" || page === "calendar") return { kind: "page", page };
  if ((page === "workspace" || page === "stock") && input.desktop && input.visitorAccess !== "closed") return { kind: "workspace" };
  return { kind: "redirect", to: "/" };
}
