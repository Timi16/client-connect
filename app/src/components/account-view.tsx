"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";

export function AccountView({ email, name }: { email: string; name: string | null }) {
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState("");

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setPwBusy(true); setPwMsg(null);
    try {
      await api("POST", "/api/account/password", { current: data.get("current"), next: data.get("next") });
      setPwMsg({ ok: true, text: "Password changed. Other devices were signed out." });
      form.reset();
    } catch (error) {
      setPwMsg({ ok: false, text: (error as Error).message });
    } finally { setPwBusy(false); }
  }

  async function signOutEverywhere() {
    setBusy("logout");
    await api("POST", "/api/account/logout-all").catch(() => {});
    window.location.assign("/login");
  }

  async function deleteAccount() {
    setBusy("delete");
    try {
      await api("DELETE", "/api/account");
      window.location.assign("/signup");
    } catch (error) {
      setPwMsg({ ok: false, text: (error as Error).message });
      setBusy("");
    }
  }

  return (
    <div className="mx-auto grid max-w-xl gap-6 p-6">
      <section className="rounded-lg border bg-card p-6">
        <h2 className="font-label text-xl font-bold tracking-tight">Account</h2>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Name</dt><dd>{name || "—"}</dd>
          <dt className="text-muted-foreground">Email</dt><dd>{email}</dd>
        </dl>
      </section>

      <section className="rounded-lg border bg-card p-6">
        <h2 className="font-label text-xl font-bold tracking-tight">Change password</h2>
        <form onSubmit={changePassword} className="mt-4 grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="current">Current password</Label>
            <Input id="current" name="current" type="password" autoComplete="current-password" required className="h-10 bg-popover" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="next">New password</Label>
            <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={8} className="h-10 bg-popover" />
          </div>
          {pwMsg && <p role="alert" className={pwMsg.ok ? "text-sm text-[var(--live)]" : "text-sm text-destructive"}>{pwMsg.text}</p>}
          <Button type="submit" disabled={pwBusy} className="h-10 w-fit">{pwBusy ? "Saving…" : "Change password"}</Button>
        </form>
      </section>

      <section className="rounded-lg border bg-card p-6">
        <h2 className="font-label text-xl font-bold tracking-tight">Sessions</h2>
        <p className="mt-1 text-sm text-muted-foreground">Sign out of Client Connect on every device, including this one.</p>
        <Button variant="outline" className="mt-4" disabled={busy === "logout"} onClick={signOutEverywhere}>
          {busy === "logout" ? "Signing out…" : "Sign out everywhere"}
        </Button>
      </section>

      <section className="rounded-lg border border-destructive/40 bg-card p-6">
        <h2 className="font-label text-xl font-bold tracking-tight text-destructive">Delete account</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          This permanently removes your account, your machines and their agents&apos; connection. It cannot be undone.
        </p>
        {!confirmDelete ? (
          <Button variant="outline" className="mt-4 border-destructive/50 text-destructive hover:bg-destructive/10" onClick={() => setConfirmDelete(true)}>
            Delete my account
          </Button>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Are you sure?</span>
            <Button variant="outline" disabled={busy === "delete"} className="border-destructive/50 text-destructive hover:bg-destructive/10" onClick={deleteAccount}>
              {busy === "delete" ? "Deleting…" : "Yes, delete everything"}
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </div>
        )}
      </section>
    </div>
  );
}
