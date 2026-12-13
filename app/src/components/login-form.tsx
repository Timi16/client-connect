"use client";

import { useState } from "react";
import Link from "next/link";
import { Logo } from "@/components/logo";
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
    const form = new FormData(event.currentTarget);
    try {
      await api("POST", "/api/login", { email: form.get("email"), password: form.get("password") });
      window.location.assign("/");
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-[340px] rounded-lg border bg-card p-7 shadow-[0_1px_0_#fff_inset,0_10px_30px_-14px_rgb(0_0_0/0.35)]">
      <Logo className="text-foreground" markClassName="size-8" />
      <p className="mt-3 text-sm text-muted-foreground">Sign in to reach your machines.</p>
      <div className="mt-6 grid gap-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required autoFocus className="h-10 bg-popover" />
      </div>
      <div className="mt-4 grid gap-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required
          aria-invalid={!!error} aria-describedby={error ? "login-error" : undefined} className="h-10 bg-popover" />
        {error && <p id="login-error" role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <Button type="submit" disabled={busy} className="mt-5 h-10 w-full">{busy ? "Signing in…" : "Sign in"}</Button>
      <p className="mt-4 text-center text-sm text-muted-foreground">
        New here? <Link href="/signup" className="font-medium text-foreground underline underline-offset-4">Create an account</Link>
      </p>
    </form>
  );
}
