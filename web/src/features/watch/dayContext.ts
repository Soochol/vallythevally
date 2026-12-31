import { createContext } from "react";
import { NO_WATCH_DAY, type WatchDay } from "./dayLine";

export const WatchDayContext = createContext<WatchDay>(NO_WATCH_DAY);
export const DayInkContext = createContext("");
