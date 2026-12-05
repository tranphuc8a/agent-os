import { useCallback, useEffect, useState } from "react";

/** Returns a function that moves focus to the element with the given id after the next render. */
export function useFocusRequest(): (elementId: string) => void {
  const [request, setRequest] = useState<{ id: string; count: number } | null>(null);
  useEffect(() => {
    if (request !== null) document.getElementById(request.id)?.focus();
  }, [request]);
  return useCallback((id: string) => {
    setRequest((previous) => ({ id, count: (previous?.count ?? 0) + 1 }));
  }, []);
}
