"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { LogOut, Plus } from "lucide-react";
import { AddMachine, type Installers } from "@/components/add-machine";
import { CameraView } from "@/components/camera-view";
import { Logo } from "@/components/logo";
import { MachineList } from "@/components/machine-list";
import { MachineSettings } from "@/components/machine-settings";
import { Screen, type ScreenState } from "@/components/screen";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { Machine, Snapshot, StartedSession } from "@/lib/types";

// Also how quickly the view follows somebody signing in or out.
const PING_EVERY = 5_000;

export function Console({ initial, installers, ready = true }: { initial: Snapshot; installers: Installers; ready?: boolean }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [streamLost, setStreamLost] = useState(false);
  const [screen, setScreen] = useState<ScreenState>({ kind: "idle" });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [camera, setCamera] = useState<Machine | null>(null);
  const [notice, setNotice] = useState("");
  // Guards against a slow reply for a machine the operator has already left.
  const attempt = useRef(0);
  const liveSession = useRef<string | null>(null);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onmessage = (event) => { setSnapshot(JSON.parse(event.data)); setStreamLost(false); };
    source.onerror = () => setStreamLost(true);
    return () => source.close();
  }, []);

  const release = useCallback((keepalive = false) => {
    const id = liveSession.current;
    liveSession.current = null;
    return id ? api("DELETE", `/api/sessions/${id}`, undefined, keepalive).catch(() => {}) : Promise.resolve();
  }, []);

  // Close the remote connection when the tab is closed.
  useEffect(() => {
    const leave = () => void release(true);
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [release]);

  const sessionId = screen.kind === "live" ? screen.session.id : null;
  const screenMachine = screen.kind === "idle" ? null : screen.machineId;
  useEffect(() => {
    if (!sessionId || !screenMachine) return;
    const timer = setInterval(() => {
      api<{ screen: number | null; maintenance: boolean }>("POST", `/api/sessions/${sessionId}/ping`).then(({ screen, maintenance }) => {
        setScreen((now) => now.kind === "live" && now.session.id === sessionId &&
          (now.session.screen !== screen || now.session.maintenance !== maintenance)
          ? { ...now, session: { ...now.session, screen, maintenance } } : now);
      }).catch((error) => {
        if (error.status !== 410 || liveSession.current !== sessionId) return;
        liveSession.current = null;
        setScreen({ kind: "ended", machineId: screenMachine, message: error.message });
      });
    }, PING_EVERY);
    return () => clearInterval(timer);
  }, [sessionId, screenMachine]);

  async function connect(machine: Machine) {
    // A double-click, or a key press while the list still has focus, must not restart the session.
    if ((screen.kind === "starting" || screen.kind === "live") && screen.machineId === machine.id) return;
    const mine = ++attempt.current;
    setNotice("");
    setScreen({ kind: "starting", machineId: machine.id });
    await release();
    try {
      const session = await api<StartedSession>("POST", `/api/machines/${machine.id}/sessions`);
      if (mine !== attempt.current) return void api("DELETE", `/api/sessions/${session.id}`).catch(() => {});
      liveSession.current = session.id;
      setScreen({ kind: "live", machineId: machine.id, session });
    } catch (error) {
      if (mine === attempt.current) setScreen({ kind: "ended", machineId: machine.id, message: (error as Error).message });
    }
  }

  function disconnect() {
    attempt.current++;
    void release();
    setScreen({ kind: "idle" });
  }

  async function change(path: string, method: string, body?: unknown) {
    setNotice("");
    try { await api(method, path, body); return true; }
    catch (error) { setNotice((error as Error).message); return false; }
  }

  async function remove(machine: Machine) {
    if (screenMachine === machine.id) disconnect();
    if (await change(`/api/machines/${machine.id}`, "DELETE")) setEditing(null);
  }

  const { machines } = snapshot;
  const linkLost = streamLost || !snapshot.connected;
  const current = machines.find((machine) => machine.id === screenMachine) ?? null;
  const edited = machines.find((machine) => machine.id === editing) ?? null;

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]">
      <header className="flex items-center gap-4 border-b px-5 py-2.5">
        <h1><Logo /></h1>
        <nav className="hidden gap-1 md:flex">
          <Link href="/activity" className="rounded px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent/60">Activity</Link>
          <Link href="/account" className="rounded px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent/60">Account</Link>
        </nav>
        {linkLost && (
          <p role="status" className="flex items-center gap-2 text-sm">
            <span className="lamp" data-state="unknown" />
            {streamLost ? "Lost contact with Client Connect. Retrying…" : "MeshCentral is not responding. Machine status is unknown."}
          </p>
        )}
        {!ready && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="lamp" data-state="unknown" />Setting up your account… refresh in a moment.
          </p>
        )}
        <div className="ml-auto flex gap-2">
          <Button onClick={() => setAdding(true)} disabled={!ready}><Plus aria-hidden />Add machine</Button>
          <Button variant="ghost" size="icon" aria-label="Sign out" title="Sign out"
            onClick={async () => { await release(); await api("POST", "/api/logout").catch(() => {}); window.location.assign("/login"); }}>
            <LogOut aria-hidden />
          </Button>
        </div>
      </header>

      <div className="grid min-h-0 grid-rows-[minmax(0,38%)_minmax(0,1fr)] md:grid-cols-[300px_minmax(0,1fr)] md:grid-rows-1">
        <nav aria-label="Machines" className="min-h-0 overflow-y-auto border-b md:border-r md:border-b-0">
          {notice && <p role="alert" className="m-3 rounded border border-destructive/40 bg-popover p-3 text-sm text-destructive">{notice}</p>}
          <MachineList
            machines={machines}
            currentId={screenMachine}
            onConnect={connect}
            onEdit={(machine) => { setNotice(""); setEditing(machine.id); }}
            onCamera={(machine) => { setNotice(""); setCamera(machine); }}
            onApprove={(machine) => change(`/api/machines/${machine.id}`, "PATCH", { enrollment: "approved" })}
            onReject={remove}
            onRestore={(machine) => change(`/api/machines/${machine.id}`, "PATCH", { enrollment: "pending" })}
            onAdd={() => setAdding(true)}
          />
        </nav>
        <main className="min-h-0 p-3">
          <Screen state={screen} machine={current} hasMachines={machines.some((m) => m.enrollment === "approved")}
            onReconnect={connect} onDisconnect={disconnect} />
        </main>
      </div>

      <AddMachine open={adding} onOpenChange={setAdding} installers={installers} />
      <CameraView machine={camera} open={!!camera} onOpenChange={(open) => { if (!open) setCamera(null); }} />
      {edited && (
        <MachineSettings key={edited.id} machine={edited} machines={machines} error={notice}
          onClose={() => { setNotice(""); setEditing(null); }}
          onSave={async (body) => { if (await change(`/api/machines/${edited.id}`, "PATCH", body)) setEditing(null); }}
          onRemove={() => remove(edited)} />
      )}
    </div>
  );
}
