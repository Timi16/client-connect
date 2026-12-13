"use client";

import { useEffect, useState } from "react";
import { SlidersHorizontal, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Machine } from "@/lib/types";

interface Props {
  machines: Machine[];
  currentId: string | null;
  onConnect(machine: Machine): void;
  onEdit(machine: Machine): void;
  onCamera(machine: Machine): void;
  onApprove(machine: Machine): void;
  onReject(machine: Machine): void;
  onRestore(machine: Machine): void;
  onAdd(): void;
}

export const displayName = (machine: Machine) => machine.label ?? machine.hostname;

function ago(time: number | null, now: number) {
  if (!time) return "Never connected";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "Last seen just now";
  if (minutes < 60) return `Last seen ${minutes} min ago`;
  if (minutes < 60 * 24) return `Last seen ${Math.floor(minutes / 60)} h ago`;
  return `Last seen ${new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** Hosts first, each followed by its own VMs. */
function withGuests(machines: Machine[]) {
  const ids = new Set(machines.map((machine) => machine.id));
  const isGuest = (machine: Machine) => !!machine.parent_machine_id && ids.has(machine.parent_machine_id);
  return machines.filter((machine) => !isGuest(machine)).flatMap((host) => [
    { machine: host, nested: false },
    ...machines.filter((m) => m.parent_machine_id === host.id).map((machine) => ({ machine, nested: true })),
  ]);
}

export function MachineList({ machines, currentId, onConnect, onEdit, onCamera, onApprove, onReject, onRestore, onAdd }: Props) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, []);

  const approved = machines.filter((machine) => machine.enrollment === "approved");
  const pending = machines.filter((machine) => machine.enrollment === "pending");
  const revoked = machines.filter((machine) => machine.enrollment === "revoked");
  const groups = [
    { title: "Connected", items: approved.filter((m) => m.status === "online") },
    { title: "Status unknown", items: approved.filter((m) => m.status === "unknown") },
    { title: "Disconnected", items: approved.filter((m) => m.status === "offline") },
  ].filter((group) => group.items.length > 0);

  // Port numbers stay put when a machine goes on or offline.
  const ports = new Map([...approved].sort((a, b) => a.created_at - b.created_at).map((machine, index) => [machine.id, index + 1]));

  if (machines.length === 0) {
    return (
      <div className="p-5">
        <p className="font-label text-xl font-semibold">No machines yet</p>
        <p className="mt-1 text-sm text-muted-foreground">Install the agent on a Windows computer and it will show up here.</p>
        <Button className="mt-4" variant="outline" onClick={onAdd}>Get the installer</Button>
      </div>
    );
  }

  return (
    <div className="pb-6">
      {pending.length > 0 && (
        <section className="m-3 rounded-lg border border-wait/50 bg-popover p-3">
          <h2 className="label">Waiting for approval</h2>
          {pending.map((machine) => (
            <div key={machine.id} className="mt-3 border-t pt-3 first-of-type:border-t-0 first-of-type:pt-0">
              <p className="flex items-center gap-2.5 font-medium"><span className="lamp shrink-0" data-state="pending" /><span className="truncate">{machine.hostname}</span></p>
              <p className="mt-0.5 truncate pl-[19px] text-xs text-muted-foreground">{machine.operating_system ?? "Reading system details…"}</p>
              <div className="mt-2.5 flex gap-2 pl-[19px]">
                <Button size="sm" onClick={() => onApprove(machine)}>Approve</Button>
                <Button size="sm" variant="ghost" onClick={() => onReject(machine)}>Reject</Button>
              </div>
            </div>
          ))}
        </section>
      )}

      {groups.map((group) => (
        <section key={group.title} className="mt-4">
          <h2 className="label flex justify-between px-5 text-muted-foreground"><span>{group.title}</span><span className="tabular-nums">{group.items.length}</span></h2>
          <ul className="mt-1.5 px-2">
            {withGuests(group.items).map(({ machine, nested }) => {
              const online = machine.status === "online";
              return (
                <li key={machine.id} className={`group relative ${nested ? "ml-5" : ""}`}>
                  <button type="button" disabled={!online} aria-current={machine.id === currentId} onClick={() => onConnect(machine)}
                    className={`port flex w-full items-center gap-3 rounded-md py-2 ${machine.enrollment === "approved" ? "pr-20" : "pr-11"} pl-3 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:translate-y-px disabled:hover:bg-transparent disabled:active:translate-y-0`}>
                    <span className="lamp shrink-0" data-state={machine.status} />
                    <span className={`w-5 shrink-0 text-center font-label text-2xl leading-none font-semibold tabular-nums ${online ? "" : "text-muted-foreground"}`}>{ports.get(machine.id)}</span>
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate font-medium ${online ? "" : "text-muted-foreground"}`}>{displayName(machine)}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {machine.machine_type === "vm" ? "VM, " : ""}
                        {online || now === null ? machine.operating_system ?? "Unknown system" : ago(machine.last_seen, now)}
                      </span>
                    </span>
                  </button>
                  {machine.enrollment === "approved" && (
                    <Button variant="ghost" size="icon-sm" onClick={() => onCamera(machine)} disabled={!online}
                      aria-label={`Camera for ${displayName(machine)}`} title={online ? "Start the camera" : "The machine must be online"}
                      className="absolute top-1/2 right-10 -translate-y-1/2 text-muted-foreground"><Video aria-hidden /></Button>
                  )}
                  <Button variant="ghost" size="icon-sm" onClick={() => onEdit(machine)} aria-label={`Settings for ${displayName(machine)}`}
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"><SlidersHorizontal aria-hidden /></Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {revoked.length > 0 && (
        <details className="mt-6 px-5">
          <summary className="label cursor-pointer text-muted-foreground">Removed ({revoked.length})</summary>
          <ul className="mt-2 grid gap-2">
            {revoked.map((machine) => (
              <li key={machine.id} className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                <span className="truncate">{displayName(machine)}</span>
                <Button size="sm" variant="ghost" onClick={() => onRestore(machine)}>Allow again</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
