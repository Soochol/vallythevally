import { useCallback } from "react";
import { useNavigate } from "react-router";
import { useCurrentPage } from "../page-rail/currentPage";
import { pathOfPage } from "../page-rail/pages";
import { useCoachStore } from "./coachStore";

export function useReplayCoachTour(): () => void {
  const navigate = useNavigate();
  const page = useCurrentPage();
  return useCallback(() => {
    useCoachStore.getState().requestReplay();
    if (page !== "workspace") void navigate(pathOfPage("workspace"));
  }, [navigate, page]);
}
