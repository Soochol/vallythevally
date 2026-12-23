const SHOW_FROM_RATIO = 0.9;

export function TextLimitCount({ length, max }: { readonly length: number; readonly max: number }) {
  if (length < max * SHOW_FROM_RATIO) return null;
  return (
    <span className="ui-text-limit num">
      {length}/{max}
    </span>
  );
}
