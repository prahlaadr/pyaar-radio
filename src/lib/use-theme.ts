import { useCallback, useEffect, useState } from "react";

// Theme: "dark" (original) or "cream" (Pyaar brand). layout.tsx applies the saved one before
// first paint; this keeps the button label in step and flips it.
export function useTheme() {
  const [theme, setTheme] = useState<"dark" | "cream">("dark");
  useEffect(() => {
    // The saved choice is the truth: a hydration re-render can drop the attribute layout.tsx set.
    let saved = "";
    try { saved = localStorage.getItem("pyaar-theme") || ""; } catch {}
    if (saved === "cream" || document.documentElement.dataset.theme === "cream") {
      document.documentElement.dataset.theme = "cream";
      setTheme("cream");
    }
  }, []);
  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "cream" : "dark";
      if (next === "cream") document.documentElement.dataset.theme = "cream";
      else delete document.documentElement.dataset.theme;
      try { localStorage.setItem("pyaar-theme", next); } catch {}
      return next;
    });
  }, []);
  return { theme, toggleTheme };
}
