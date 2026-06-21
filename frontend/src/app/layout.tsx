import type { Metadata } from "next";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/navbar";
import { Providers } from "@/components/providers";
import "./globals.css";
import "material-symbols";
import { Toaster } from "sonner";

export const metadata: Metadata = {
  title: "iWallet | Secure Wallet Infrastructure for AI Agents",
  description:
    "Create, fund, monitor, and audit iWallets for existing AI agents on Sui without exposing private keys.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head />
      <body className="flex min-h-full flex-col">
        <Providers>
          <Navbar />
          {children}
          <Toaster position="bottom-right" richColors />

          <Footer />
        </Providers>
      </body>
    </html>
  );
}
