"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { Installers } from "@/lib/types";

export type { Installers } from "@/lib/types";

type Build = { status: "preparing" | "ready" | "error"; links: Installers; error?: string };

export function AddMachine({ open, onOpenChange, installers }: { open: boolean; onOpenChange(open: boolean): void; installers: Installers }) {
  const [build, setBuild] = useState<Build>({ status: "preparing", links: installers });
  const [copied, setCopied] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBuild({ status: "preparing", links: installers });
    setCopied(null);
    api<{ ready: boolean } & Installers>("POST", "/api/installer")
      .then((data) => {
        if (cancelled) return;
        setBuild(data.ready
          ? { status: "ready", links: { x64: data.x64, arm64: data.arm64 } }
          : { status: "error", links: installers, error: "The installer is still being prepared." });
      })
      .catch((error) => { if (!cancelled) setBuild({ status: "error", links: installers, error: (error as Error).message }); });
    return () => { cancelled = true; };
  }, [open, installers, attempt]);

  async function copy(kind: keyof Installers) {
    try { await navigator.clipboard.writeText(build.links[kind]); setCopied(kind); setTimeout(() => setCopied(null), 2000); }
    catch { setCopied("failed"); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold">Add a machine</DialogTitle>
          <DialogDescription>Send this link to the computer&apos;s owner. Only install it with their permission.</DialogDescription>
        </DialogHeader>

        {build.status === "preparing" && (
          <p role="status" className="flex items-center gap-2 rounded border bg-card p-3 text-sm text-muted-foreground">
            <span className="lamp" data-state="pending" />Preparing your installer… this takes a few seconds.
          </p>
        )}

        {build.status === "error" && (
          <div className="rounded border border-destructive/40 bg-popover p-3 text-sm">
            <p role="alert" className="text-destructive">{build.error}</p>
            <Button variant="outline" className="mt-2" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </div>
        )}

        {build.status === "ready" && (
          <>
            <div className="grid gap-2">
              <code className="block max-h-20 overflow-y-auto rounded border bg-card p-3 font-mono text-xs break-all">{build.links.x64}</code>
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
            <p className="text-xs text-muted-foreground">Camera sharing is included, so the camera button works without a second download.</p>
            <p className="text-xs text-muted-foreground">If Windows warns about an unknown publisher, they choose More info, then Run anyway. The installer is not code signed yet.</p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
