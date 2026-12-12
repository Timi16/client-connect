"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";

export function LoginForm() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", "/api/login", { password: new FormData(event.currentTarget).get("password") });
      window.location.assign("/");
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-[340px] rounded-lg border bg-card p-7 shadow-[0_1px_0_#fff_inset,0_10px_30px_-14px_rgb(0_0_0/0.35)]">
      <h1 className="font-label text-3xl font-bold tracking-tight">Client Connect</h1>
      <p className="mt-1 text-sm text-muted-foreground">Sign in to reach your machines.</p>
      <div className="mt-6 grid gap-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required autoFocus
          aria-invalid={!!error} aria-describedby={error ? "login-error" : undefined} className="h-10 bg-popover" />
        {error && <p id="login-error" role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <Button type="submit" disabled={busy} className="mt-5 h-10 w-full">{busy ? "Signing in…" : "Sign in"}</Button>
    </form>
  );
}
