"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { SessionInfo } from "@/lib/types";

function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

const when = (ts: number) => new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function ActivityView() {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [ending, setEnding] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setSessions((await api<{ sessions: SessionInfo[] }>("GET", "/api/activity")).sessions); setError(""); }
    catch (reason) { setError((reason as Error).message); }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { setNow(Date.now()); void load(); }, 5000);
    return () => clearInterval(timer);
  }, [load]);

  async function end(id: string) {
    setEnding(id);
    await api("DELETE", `/api/sessions/${id}`).catch(() => {});
    await load();
    setEnding(null);
  }

  const active = sessions?.filter((s) => s.status === "active" || s.status === "ending") ?? [];
  const past = sessions?.filter((s) => s.status === "ended" || s.status === "expired") ?? [];

  return (
    <div className="mx-auto grid max-w-3xl gap-6 p-6">
      {error && <p role="alert" className="rounded border border-destructive/40 bg-popover p-3 text-sm text-destructive">{error}</p>}

      <section className="rounded-lg border bg-card p-6">
        <div className="flex items-center gap-2">
          <h2 className="font-label text-xl font-bold tracking-tight">Live sessions</h2>
          {active.length > 0 && <span className="lamp" data-state="online" />}
        </div>
        {active.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No remote session is open right now.</p>
        ) : (
          <ul className="mt-4 grid gap-2">
            {active.map((s) => (
              <li key={s.id} className="flex items-center gap-3 rounded border bg-popover p-3">
                <span className="lamp" data-state="online" />
                <div className="min-w-0">
                  <p className="truncate font-medium">{s.machine_name}</p>
                  <p className="text-xs text-muted-foreground">Started {when(s.started_at)} · {duration(now - s.started_at)}</p>
                </div>
                <Button variant="outline" className="ml-auto" disabled={ending === s.id} onClick={() => end(s.id)}>
                  {ending === s.id ? "Ending…" : "End"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border bg-card p-6">
        <h2 className="font-label text-xl font-bold tracking-tight">History</h2>
        {sessions === null ? (
          <p className="mt-2 text-sm text-muted-foreground">Loading…</p>
        ) : past.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No past sessions yet.</p>
        ) : (
          <table className="mt-4 w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="pb-2 font-medium">Machine</th>
                <th className="pb-2 font-medium">Started</th>
                <th className="pb-2 font-medium">Length</th>
                <th className="pb-2 font-medium">Ended</th>
              </tr>
            </thead>
            <tbody>
              {past.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2 pr-3 font-medium">{s.machine_name}</td>
                  <td className="py-2 pr-3 text-muted-foreground">{when(s.started_at)}</td>
                  <td className="py-2 pr-3 text-muted-foreground">{s.ended_at ? duration(s.ended_at - s.started_at) : "—"}</td>
                  <td className="py-2 text-muted-foreground">{s.status === "expired" ? "Timed out" : "Closed"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
