interface Props {
  readonly lower: string;
  readonly raise: string;
  readonly disabled?: boolean;
  readonly onStep: (direction: -1 | 1) => void;
}

export function PriceStepper({ lower, raise, disabled = false, onStep }: Props) {
  return (
    <span className="cpo-step">
      <button type="button" aria-label={lower} disabled={disabled} onClick={() => onStep(-1)}>−</button>
      <button type="button" aria-label={raise} disabled={disabled} onClick={() => onStep(1)}>+</button>
    </span>
  );
}
