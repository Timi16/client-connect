"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Machine, MachineType } from "@/lib/types";
import { displayName } from "@/components/machine-list";

interface Props {
  machine: Machine;
  machines: Machine[];
  error: string;
  onClose(): void;
  onSave(body: { label: string; machine_type: MachineType; parent_machine_id: string | null }): Promise<void>;
  onRemove(): Promise<void>;
}

const select = "h-9 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function MachineSettings({ machine, machines, error, onClose, onSave, onRemove }: Props) {
  const [label, setLabel] = useState(machine.label ?? "");
  const [type, setType] = useState(machine.machine_type);
  const [host, setHost] = useState(machine.parent_machine_id ?? "");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const hosts = machines.filter((m) => m.id !== machine.id && m.machine_type === "physical" && m.enrollment === "approved");

  const run = async (work: () => Promise<void>) => { setBusy(true); try { await work(); } finally { setBusy(false); } };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold">{displayName(machine)}</DialogTitle>
          <DialogDescription>{machine.hostname}{machine.operating_system ? `, ${machine.operating_system}` : ""}</DialogDescription>
        </DialogHeader>

        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void run(() => onSave({ label, machine_type: type, parent_machine_id: type === "vm" && host ? host : null })); }}>
          <div className="grid gap-1.5">
            <Label htmlFor="label">Name</Label>
            <Input id="label" value={label} maxLength={100} placeholder={machine.hostname} onChange={(event) => setLabel(event.target.value)} className="h-9" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="type">Type</Label>
            <select id="type" value={type} onChange={(event) => setType(event.target.value as MachineType)} className={select}>
              <option value="physical">Physical computer</option>
              <option value="vm">Virtual machine</option>
            </select>
          </div>
          {type === "vm" && (
            <div className="grid gap-1.5">
              <Label htmlFor="host">Runs on</Label>
              <select id="host" value={host} onChange={(event) => setHost(event.target.value)} className={select}>
                <option value="">Not set</option>
                {hosts.map((m) => <option key={m.id} value={m.id}>{displayName(m)}</option>)}
              </select>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={busy} className="h-9 justify-self-start">Save</Button>
        </form>

        <div className="border-t pt-4">
          {confirming ? (
            <>
              <p className="text-sm">This ends any session, uninstalls the agent and blocks this machine. If it is offline, that happens when it next connects.</p>
              <div className="mt-3 flex gap-2">
                <Button variant="destructive" disabled={busy} onClick={() => run(onRemove)}>{busy ? "Removing…" : "Remove machine"}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Keep it</Button>
              </div>
            </>
          ) : <Button variant="destructive" onClick={() => setConfirming(true)}>Remove this machine</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
