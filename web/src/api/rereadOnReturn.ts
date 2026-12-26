interface AccountDocumentRead {
  readonly state: { readonly data: unknown };
}

export const rereadOnReturn = ({ state }: AccountDocumentRead): "always" | false => (state.data === undefined ? false : "always");
