"use client";

import Link from "next/link";
import { useState } from "react";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { AuthButtons } from "@/components/auth-buttons";
import { ThemeToggle } from "@/components/theme-toggle";
import { HiOutlineBars3, HiOutlineWallet, HiOutlineXMark } from "react-icons/hi2";
import { useCurrentAccount } from "@mysten/dapp-kit";

const nav = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/iwallets", label: "iWallets" },
  { href: "/iwallets/create", label: "Create" },
  { href: "/trade", label: "Trade" },
  { href: "/agents", label: "Agents" },
  { href: "/settings", label: "Settings" },
];

export function Navbar() {
  const [open, setOpen] = useState(false);
  const account = useCurrentAccount();

  if (!account?.address) {
    return (
      <header className="fixed left-0 top-0 z-50 flex w-full items-center justify-between border-b border-border bg-canvas px-5 py-4 sm:px-8 lg:px-10">
        <Link href="/" className="flex items-center gap-3">
          <p className="text-base font-semibold text-ink">iWallet</p>
        </Link>
        <AuthButtons />
      </header>
    );
  }

  return (
    <>
      {/* Mobile top bar */}
      <div className="flex w-full items-center justify-between border-b border-border bg-canvas px-5 py-4 lg:hidden">
        <Link href="/" className="flex items-center gap-3">
          <p className="text-base font-semibold text-ink">iWallet</p>
        </Link>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="grid h-10 w-10 place-items-center rounded-2xl border border-border bg-elevated text-ink"
        >
          {open ? <HiOutlineXMark /> : <HiOutlineBars3 />}
        </button>
      </div>

      {/* Sidebar for Desktop / Mobile Drawer */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-border bg-canvas transition-transform duration-200 lg:static lg:translate-x-0 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="hidden items-center gap-3 border-b border-border px-6 py-5 lg:flex">
          <p className="text-base font-semibold text-ink">iWallet</p>
        </div>

        <nav className="flex flex-1 flex-col gap-2 p-4">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className="rounded-xl px-4 py-3 text-sm font-medium text-muted transition hover:bg-elevated hover:text-ink"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="border-t border-border p-4 flex flex-col gap-3">
          <AuthButtons className="flex flex-col gap-2" />
        </div>
      </aside>

      {/* Mobile backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setOpen(false)}
        />
      )}
    </>
  );
}
