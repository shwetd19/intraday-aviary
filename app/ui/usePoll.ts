"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Fetch a JSON url now and every `ms`, but only while the tab is visible (saves battery on the phone). */
export function usePoll<T>(url: string, ms = 4000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unauth, setUnauth] = useState(false);
  const [at, setAt] = useState(0);
  const urlRef = useRef(url);
  urlRef.current = url;
  const load = useCallback(async () => {
    const u = urlRef.current;
    try {
      const r = await fetch(u, { cache: "no-store" });
      if (r.status === 401) { setUnauth(true); return; }
      const j = await r.json();
      if (u !== urlRef.current) return; // the page moved on while this was loading
      if (!r.ok) { setError(j.error ?? `HTTP ${r.status}`); return; }
      setUnauth(false); setError(null); setData(j); setAt(Date.now());
    } catch { setError("Can't reach the server. Retrying…"); }
  }, []);
  useEffect(() => {
    setData(null); setError(null);
    void load();
    const tick = () => { if (document.visibilityState === "visible") void load(); };
    const t = setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [url, ms, load]);
  return { data, error, unauth, at, reload: load };
}

export async function post<T = { ok: boolean; error?: string }>(url: string, body: object): Promise<T & { error?: string }> {
  try {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return await r.json();
  } catch { return { error: "Can't reach the server" } as T & { error?: string }; }
}
