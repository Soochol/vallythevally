import { createContext, useContext } from "react";
import type { KstDate } from "../../api/generated/KstDate";

const PageBasisDayContext = createContext<KstDate | undefined>(undefined);

export const PageBasisDayProvider = PageBasisDayContext.Provider;

export const useDiffersFromPageBasis = (day: KstDate | undefined): boolean => {
  const pageDay = useContext(PageBasisDayContext);
  return day !== undefined && day !== pageDay;
};
