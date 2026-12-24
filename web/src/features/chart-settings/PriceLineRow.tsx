import { useState } from "react";
import type { PriceLineSettings } from "../../chart/priceLine";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { LineSettingRow } from "./LineSettingRow";

export function PriceLineRow({ cellId, value }: { readonly cellId: WindowId; readonly value: PriceLineSettings }) {
  const [colorOpen, setColorOpen] = useState(false);
  return (
    <LineSettingRow
      name="현재가 선"
      label="현재가 선"
      switchLabel="현재가 선"
      level="priceLine"
      line={value}
      fullName
      colorOpen={colorOpen}
      onToggleColor={() => setColorOpen((open) => !open)}
      onCloseColor={() => setColorOpen(false)}
      onChange={(patch) => useLayoutStore.getState().setPriceLine(cellId, { ...value, ...patch })}
    />
  );
}
