export function onlyDrawingRequests(drawings: typeof fetch): typeof fetch {
  return async (input, options) => {
    const url = input instanceof Request ? input.url : String(input);
    return new URL(url, "http://localhost").pathname.startsWith("/api/drawings") ? drawings(input, options) : Response.json([]);
  };
}
