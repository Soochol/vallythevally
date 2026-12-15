import { TAPE_INDEX_NOTICE } from "../../layout/windows/tapeMatrixConfig";
import { isStockCode } from "../../lib/symbol";
import { useSymbolDragStore } from "../../stores/symbolDrag";

export function TapeDropLabel({ currentName }: { currentName: string | null }) {
  const payload = useSymbolDragStore((s) => s.payload);
  if (payload === null) return null;
  const copied = payload.cell !== undefined;
  const text =
    !isStockCode(payload.code) ? TAPE_INDEX_NOTICE
      : currentName !== null ? `${currentName} 대신 ${payload.name}${copied ? " 복사" : ""}`
      : `${payload.name} ${copied ? "복사해 넣기" : "넣기"}`;
  return (
    <span className="tm-drop-label" data-testid="tape-drop-label">
      {text}
    </span>
  );
}
