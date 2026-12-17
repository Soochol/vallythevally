import type { LinkColor } from "../../api/generated/LinkColor";
import { LINK_COLORS } from "../../api/linkColors";

export const SWATCH_COUNT = LINK_COLORS.length + 1;
const OFF_INDEX = 0;
const ROW_LENGTH = LINK_COLORS.length / 2;
const FIRST_COLOR = 1;
const LAST_COLOR = LINK_COLORS.length;
const SECOND_ROW_START = FIRST_COLOR + ROW_LENGTH;

export function swatchIndexOfLink(link: LinkColor | null): number {
  return link === null ? OFF_INDEX : LINK_COLORS.indexOf(link) + FIRST_COLOR;
}

export function swatchIndexAfterKey(index: number, key: string): number | null {
  const isOff = index === OFF_INDEX;
  const inSecondRow = index >= SECOND_ROW_START;
  switch (key) {
    case "ArrowRight": return isOff ? OFF_INDEX : Math.min(index + 1, LAST_COLOR);
    case "ArrowLeft": return isOff ? OFF_INDEX : Math.max(index - 1, FIRST_COLOR);
    case "ArrowDown": return isOff || inSecondRow ? OFF_INDEX : index + ROW_LENGTH;
    case "ArrowUp": return isOff ? SECOND_ROW_START : inSecondRow ? index - ROW_LENGTH : index;
    case "Home": return FIRST_COLOR;
    case "End": return OFF_INDEX;
  }
  const letter = LINK_COLORS.find((link) => link === key.toLowerCase());
  return key.length === 1 && letter !== undefined ? swatchIndexOfLink(letter) : null;
}
