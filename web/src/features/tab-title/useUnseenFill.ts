import { useEffect, useState } from "react";
import { subscribeFillOccurrences } from "../../stores/orderSound";

export function useUnseenFill(): boolean {
  const [unseen, setUnseen] = useState(false);
  useEffect(() => {
    const stopFills = subscribeFillOccurrences(() => {
      if (document.visibilityState === "hidden") setUnseen(true);
    });
    const onVisible = () => {
      if (document.visibilityState === "visible") setUnseen(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopFills();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return unseen;
}
