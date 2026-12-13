"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

const LINKS = [
  { href: "/", label: "Dashboard" },
  { href: "/activity", label: "Activity" },
  { href: "/account", label: "Account" },
];

export function TopNav() {
  const path = usePathname();
  return (
    <header className="flex items-center gap-2 border-b px-5 py-2.5">
      <Link href="/" aria-label="Client Connect"><Logo /></Link>
      <nav className="ml-4 flex gap-1">
        {LINKS.map((link) => (
          <Link key={link.href} href={link.href}
            aria-current={path === link.href ? "page" : undefined}
            className="rounded px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent/60 aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground">
            {link.label}
          </Link>
        ))}
      </nav>
      <Button variant="ghost" size="icon" aria-label="Sign out" title="Sign out" className="ml-auto"
        onClick={async () => { await api("POST", "/api/logout").catch(() => {}); window.location.assign("/login"); }}>
        <LogOut aria-hidden />
      </Button>
    </header>
  );
}
