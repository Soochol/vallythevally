import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router";
import { pageOfPath, pathOfPage } from "../page-rail/pages";
import { useCoachStore } from "./coachStore";

export function useReplayCoachTour(): () => void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return useCallback(() => {
    useCoachStore.getState().requestReplay();
    if (pageOfPath(pathname) !== "workspace") void navigate(pathOfPage("workspace"));
  }, [navigate, pathname]);
}
