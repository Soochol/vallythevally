import { useState } from "react";
import type { Located } from "../codeText";

export function useTuningBasis() {
  const [located, setLocated] = useState<Located | null>(null);
  return {
    located,
    tuned: (from: Located | null) => setLocated((held) => held ?? from),
    restructured: (to: Located) => setLocated(to),
    forget: () => setLocated(null),
  };
}
