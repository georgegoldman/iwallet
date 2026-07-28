"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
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
  { href: "/pitch", label: "Pitch" },
  { href: "/settings", label: "Settings" },
];

export function Navbar() {
  const [open, setOpen] = useState(false);
  const account = useCurrentAccount();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  
  const currentTab = searchParams?.get("tab") || "Agent";
  const isIWalletPage = pathname?.startsWith("/iwallets/") && pathname !== "/iwallets/create" && pathname !== "/iwallets";

  if (!account?.address) {
    return (
      <header className="fixed left-0 top-0 z-50 flex w-full items-center justify-between bg-transparent px-5 py-4 sm:px-8 lg:px-10 transition-colors duration-300">
        <Link href="/" className="flex items-center gap-3">
          <h2 className="text-2xl font-bold font-[family-name:var(--font-syncopate)] tracking-wider text-white">iWallet</h2>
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
          <h2 className="text-2xl font-bold font-[family-name:var(--font-syncopate)] tracking-wider text-ink">iWallet</h2>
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
          <h2 className="text-2xl font-bold font-[family-name:var(--font-syncopate)] tracking-wider text-ink">iWallet</h2>
        </div>

        <nav className="flex flex-1 flex-col gap-2 p-4">
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className={`rounded-xl px-4 py-3 text-sm font-medium transition ${
                pathname === item.href || (item.href === "/iwallets" && isIWalletPage)
                  ? "bg-elevated text-ink"
                  : "text-muted hover:bg-elevated hover:text-ink"
              }`}
            >
              {item.label}
            </Link>
          ))}

          {isIWalletPage && (
            <div className="mt-4 flex flex-col gap-1">
              <div className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-dim">
                iWallet View
              </div>
              {["Portfolio", "Agent", "Agent Memory", "Agent Trades", "Activity"].map((t) => (
                <Link
                  key={t}
                  href={`${pathname}?tab=${t}`}
                  onClick={() => setOpen(false)}
                  className={`rounded-xl px-4 py-3 text-sm font-medium transition ${
                    currentTab === t
                      ? "bg-accent/10 text-accent"
                      : "text-muted hover:bg-elevated hover:text-ink"
                  }`}
                >
                  {t}
                </Link>
              ))}
            </div>
          )}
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
