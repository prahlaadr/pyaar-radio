"use client";

import { useState } from "react";

// Copies the address of the page it is on (without any query string).
export default function CopyLinkButton() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin + window.location.pathname);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  };
  return (
    <button onClick={copy} className="min-h-[36px] px-4 text-xs uppercase tracking-wider bg-accent text-accent-foreground">
      <span aria-live="polite">{state === "copied" ? "Link copied" : state === "failed" ? "Copy failed" : "Copy link"}</span>
    </button>
  );
}
