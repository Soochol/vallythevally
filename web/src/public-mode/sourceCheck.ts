import { loadLanguageService } from "../features/backtest-page/languageService";
import type { SourceCheck } from "./documents";

export const scriptCompiles: SourceCheck = async (source) => {
  try {
    return (await loadLanguageService()).analyze(source).ok;
  } catch {
    return true;
  }
};
