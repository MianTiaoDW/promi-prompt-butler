import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useChromeStorage } from "./useChromeStorage";

export type ThemeMode = "light" | "dark" | "system";
export const THEME_STORAGE_KEY = "prompt-butler-theme";

export function useTheme() {
  const rootRef = useRef<HTMLElement | null>(null);
  const { value, setValue, isLoading } = useChromeStorage<ThemeMode>(THEME_STORAGE_KEY, "light");
  const mode: ThemeMode = value === "light" || value === "system" ? value : "dark";
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const resolved = mode === "system" ? systemDark ? "dark" : "light" : mode;
  useLayoutEffect(() => {
    const surface = rootRef.current;
    if (surface) surface.hidden = isLoading;
    const root = rootRef.current?.getRootNode();
    const target = root instanceof ShadowRoot ? root.host : document.documentElement;
    target.setAttribute("data-theme", resolved);
  }, [resolved, isLoading]);
  return { rootRef, mode, setMode: setValue, resolved };
}
