"use client";

import { useState } from "react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";

export function SignupForm({ mode }: { mode: "open" | "invite" | "email" | "closed" }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (mode === "closed") {
    return (
      <div className="w-full max-w-[340px] rounded-lg border bg-card p-7 text-center">
        <h1 className="font-label text-2xl font-bold tracking-tight">Sign-ups are closed</h1>
        <p className="mt-2 text-sm text-muted-foreground">Check back later, or ask for an invite.</p>
        <Link href="/login" className="mt-4 inline-block text-sm font-medium text-foreground underline underline-offset-4">Back to sign in</Link>
      </div>
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      await api("POST", "/api/signup", {
        name: form.get("name"),
        email: form.get("email"),
        password: form.get("password"),
        invite: form.get("invite"),
      });
      window.location.assign("/");
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-[340px] rounded-lg border bg-card p-7 shadow-[0_1px_0_#fff_inset,0_10px_30px_-14px_rgb(0_0_0/0.35)]">
      <Logo className="text-foreground" markClassName="size-8" />
      <h1 className="mt-3 font-label text-2xl font-bold tracking-tight">Create your account</h1>
      <p className="mt-1 text-sm text-muted-foreground">Your machines stay private to you.</p>
      <div className="mt-6 grid gap-2">
        <Label htmlFor="name">Name <span className="text-muted-foreground">(optional)</span></Label>
        <Input id="name" name="name" autoComplete="name" className="h-10 bg-popover" />
      </div>
      <div className="mt-4 grid gap-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required className="h-10 bg-popover" />
      </div>
      <div className="mt-4 grid gap-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} className="h-10 bg-popover" />
      </div>
      {mode === "invite" && (
        <div className="mt-4 grid gap-2">
          <Label htmlFor="invite">Invite code</Label>
          <Input id="invite" name="invite" required className="h-10 bg-popover" />
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy} className="mt-5 h-10 w-full">{busy ? "Creating…" : "Create account"}</Button>
      <p className="mt-4 text-center text-sm text-muted-foreground">
        Already have an account? <Link href="/login" className="font-medium text-foreground underline underline-offset-4">Sign in</Link>
      </p>
    </form>
  );
}
