import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";

export const barsOf = (page: BarsPage | undefined): readonly Bar[] => (page === undefined ? [] : page.current === null ? page.bars : [...page.bars, page.current]);
