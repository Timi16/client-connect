"use client";

import { useEffect, useRef, useState } from "react";
import { Maximize, Unplug } from "lucide-react";
import { displayName } from "@/components/machine-list";
import { Button } from "@/components/ui/button";
import type { Machine, StartedSession } from "@/lib/types";

export type ScreenState =
  | { kind: "idle" }
  | { kind: "starting"; machineId: string }
  | { kind: "live"; machineId: string; session: StartedSession }
  | { kind: "ended"; machineId: string; message: string };

interface Props {
  state: ScreenState;
  machine: Machine | null;
  hasMachines: boolean;
  onReconnect(machine: Machine): void;
  onDisconnect(): void;
}

const dark = "border-white/20 bg-white/5 text-white hover:bg-white/15 hover:text-white";

function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const two = (value: number) => String(value).padStart(2, "0");
  return <span className="font-mono text-xs text-white/60 tabular-nums">{two(Math.floor(seconds / 3600))}:{two(Math.floor(seconds / 60) % 60)}:{two(seconds % 60)}</span>;
}

function Live({ machine, session, onDisconnect }: { machine: Machine; session: StartedSession; onDisconnect(): void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState(machine.status);
  const [reloads, setReloads] = useState(0);
  if (machine.status !== status) {
    // The machine came back after a restart or a lost network: open its screen again.
    if (machine.status === "online") setReloads(reloads + 1);
    setStatus(machine.status);
  }
  const online = machine.status === "online";

  // Read by meshcentral/web/custom.js.
  const src = session.screen === null ? session.url : `${session.url}#tsid=${session.screen}`;

  // Typing should reach the remote machine, not the button that opened it.
  function takeFocus() {
    if (!document.querySelector('[role="dialog"]')) frame.current?.focus();
  }

  return (
    <>
      <div className="flex items-center gap-3 border-b border-black bg-screen-edge px-3 py-1.5">
        <span className="lamp !shadow-none" data-state={online ? "online" : "unknown"} />
        <h2 className="truncate font-label text-lg leading-none font-semibold">{displayName(machine)}</h2>
        {online ? <Elapsed /> : <span role="status" className="text-sm text-white/70">Lost contact. The screen reopens when the machine is back.</span>}
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" className={dark} disabled={!online} onClick={() => frame.current?.requestFullscreen().catch(() => {})}><Maximize aria-hidden />Full screen</Button>
          <Button size="sm" variant="outline" className={dark} onClick={onDisconnect}><Unplug aria-hidden />End session</Button>
        </div>
      </div>
      <iframe key={`${reloads}:${session.screen}`} ref={frame} src={src} onLoad={takeFocus} title={`Screen of ${displayName(machine)}`}
        allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-screen" />
    </>
  );
}

export function Screen({ state, machine, hasMachines, onReconnect, onDisconnect }: Props) {
  return (
    <section aria-label="Remote screen" className="bezel flex h-full flex-col overflow-hidden rounded-lg text-white">
      {state.kind === "live" && machine ? (
        <Live key={state.session.id} machine={machine} session={state.session} onDisconnect={onDisconnect} />
      ) : (
        <div className="scan grid flex-1 place-items-center p-8 text-center">
          <div role="status" className="max-w-sm">
            {state.kind === "starting" && <p className="font-label text-2xl font-semibold">Connecting to {machine ? displayName(machine) : "machine"}…</p>}
            {state.kind === "ended" && (
              <>
                <p className="font-label text-2xl font-semibold">{machine ? displayName(machine) : "Session"} is not connected</p>
                <p className="mt-2 text-white/70">{state.message}</p>
                {machine?.status === "online" && machine.enrollment === "approved" && (
                  <Button variant="outline" className={`mt-5 ${dark}`} onClick={() => onReconnect(machine)}>Connect again</Button>
                )}
              </>
            )}
            {state.kind === "idle" && (
              <>
                <p className="font-label text-2xl font-semibold">{hasMachines ? "Pick a machine" : "No signal"}</p>
                <p className="mt-2 text-white/60">{hasMachines ? "Its screen opens here." : "Approve a machine and its screen can open here."}</p>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
