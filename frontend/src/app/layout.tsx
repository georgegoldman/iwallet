import type { Metadata } from "next";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/navbar";
import { Providers } from "@/components/providers";
import { RequireAuth } from "@/components/require-auth";
import { Roboto, Syncopate } from "next/font/google";
import "./globals.css";
import "material-symbols";
import { Toaster } from "sonner";

const roboto = Roboto({
  weight: ["300", "400", "500", "700"],
  subsets: ["latin"],
  variable: "--font-roboto",
});

const syncopate = Syncopate({
  weight: ["400", "700"],
  subsets: ["latin"],
  variable: "--font-syncopate",
});

export const metadata: Metadata = {
  title: "iWallet | Secure Wallet Infrastructure for AI Agents",
  description:
    "Create, fund, monitor, and audit iWallets for existing AI agents on Sui without exposing private keys.",
  icons: {
    icon: "/mascot.jpeg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head />
      <body className={`${roboto.variable} ${syncopate.variable} font-sans flex min-h-screen flex-col overflow-hidden`}>
        <Providers>
          <RequireAuth />
          <div className="flex flex-col lg:flex-row h-screen w-full">
            <Navbar />
            <div className="flex-1 h-full overflow-y-auto relative">
              {children}
              <Toaster position="bottom-right" richColors />
              <Footer />
            </div>
          </div>
        </Providers>
      </body>
    </html>
  );
}
