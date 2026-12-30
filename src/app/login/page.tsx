"use client";

import { useEffect, useState } from "react";
import { isOwnerView } from "@/lib/view";

export default function Login() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loggedIn, setLoggedIn] = useState(false);
  useEffect(() => setLoggedIn(isOwnerView()), []);

  // A full page load, not a client-side move: the app must start over with the new access
  const logOut = async () => {
    await fetch("/api/login", { method: "DELETE" });
    window.location.assign("/");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });

    if (res.ok) {
      // back to the page that asked for the login; only ever an address on this site
      const next = new URL(new URLSearchParams(window.location.search).get("next") || "/", window.location.origin);
      window.location.assign(next.origin === window.location.origin ? next.href : "/");
    } else {
      setError((await res.json().catch(() => null))?.error || "Something went wrong. Try again.");
      setPassword("");
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <form onSubmit={handleSubmit} className="w-72 space-y-4">
        <h1 className="text-sm font-bold uppercase tracking-[0.2em] text-center">
          Pyaar Radio
        </h1>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          autoFocus
          className="w-full px-4 py-2 bg-surface border border-border-strong text-sm text-white placeholder-faint focus:outline-none focus:border-red-500 transition-colors"
        />
        {error && (
          <p className="text-red-500 text-[10px] uppercase tracking-wider text-center">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="w-full py-2 text-[10px] uppercase tracking-wider bg-red-600 hover:bg-red-500 text-accent-foreground transition-colors"
        >
          Enter
        </button>
        {loggedIn && (
          <button type="button" onClick={logOut} className="w-full py-2 text-[10px] uppercase tracking-wider text-muted hover:text-white transition-colors">
            You are logged in. Log out
          </button>
        )}
      </form>
    </div>
  );
}
