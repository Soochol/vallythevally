import { queryOptions } from "@tanstack/react-query";
import { rereadOnReturn } from "../../api/rereadOnReturn";
import { fetchStrategies } from "../../api/strategies";

export const strategiesQuery = queryOptions({
  queryKey: ["strategies"],
  queryFn: ({ signal }) => fetchStrategies(signal),
  refetchOnWindowFocus: rereadOnReturn,
});
