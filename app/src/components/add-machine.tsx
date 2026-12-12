"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface Installers { x64: string; arm64: string }

export function AddMachine({ open, onOpenChange, installers }: { open: boolean; onOpenChange(open: boolean): void; installers: Installers }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(kind: keyof Installers) {
    try { await navigator.clipboard.writeText(installers[kind]); setCopied(kind); setTimeout(() => setCopied(null), 2000); }
    catch { setCopied("failed"); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold">Add a machine</DialogTitle>
          <DialogDescription>Send this link to the computer&apos;s owner. Only install it with their permission.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <code className="block max-h-20 overflow-y-auto rounded border bg-card p-3 font-mono text-xs break-all">{installers.x64}</code>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => copy("x64")}>{copied === "x64" ? "Copied" : "Copy link"}</Button>
            <Button variant="outline" onClick={() => copy("arm64")}>{copied === "arm64" ? "Copied" : "Copy ARM link"}</Button>
          </div>
          {copied === "failed" && <p role="alert" className="text-sm text-destructive">Copying was blocked. Select the link above and copy it.</p>}
          <p className="text-xs text-muted-foreground">Most PCs need the first link. Use the ARM one only for ARM computers, such as Snapdragon laptops. It opens an older style installer.</p>
        </div>
        <ol className="grid list-decimal gap-1.5 pl-5 text-sm">
          <li>They open the link, open the file it downloads, click Install and choose Yes.</li>
          <li>The computer appears here under Waiting for approval. Approve it to connect.</li>
        </ol>
        <p className="text-xs text-muted-foreground">If Windows warns about an unknown publisher, they choose More info, then Run anyway. The installer is not code signed yet.</p>
      </DialogContent>
    </Dialog>
  );
}
