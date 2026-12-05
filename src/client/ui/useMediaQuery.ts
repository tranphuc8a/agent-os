import { useSyncExternalStore } from "react";

/** Layout breakpoints in px (antd defaults), shared by CSS comments and JS. */
export const BREAKPOINTS = { sm: 576, md: 768, lg: 992, xl: 1200 } as const;

export const MEDIA = {
  md: `(min-width: ${String(BREAKPOINTS.md)}px)`,
  lg: `(min-width: ${String(BREAKPOINTS.lg)}px)`,
  dark: "(prefers-color-scheme: dark)",
} as const;

/**
 * Synchronous media-query subscription (no first-paint flip). Without `window` (tests, SSR) the
 * result is `serverValue`: desktop layout, light theme.
 */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => {
        list.removeEventListener("change", notify);
      };
    },
    () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(query).matches
        : serverValue,
    () => serverValue,
  );
}

export const useIsMd = (): boolean => useMediaQuery(MEDIA.md, true);
export const useIsLg = (): boolean => useMediaQuery(MEDIA.lg, true);
export const usePrefersDark = (): boolean => useMediaQuery(MEDIA.dark, false);
