import type { Metadata } from "next";
import { Footer } from "@/components/footer";
import { Navbar } from "@/components/navbar";
import { Providers } from "@/components/providers";
import { RequireAuth } from "@/components/require-auth";
import { Roboto, Syncopate } from "next/font/google";
import Script from "next/script";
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
    icon: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <Script id="suppress-wallet-inject" strategy="beforeInteractive">{`
          (function(){
            var orig = console.error;
            console.error = function() {
              var m = typeof arguments[0] === 'string' ? arguments[0] : '';
              if (
                m.indexOf('window.solana') !== -1 ||
                m.indexOf('window.sui') !== -1 ||
                m.indexOf('Phantom') !== -1 ||
                m.indexOf('Slush') !== -1 ||
                m.indexOf('uninstalling') !== -1 ||
                m.indexOf('wallet') !== -1 && m.indexOf('set window') !== -1
              ) return;
              orig.apply(console, arguments);
            };
          })();
        `}</Script>
      </head>
      <body className={`${roboto.variable} ${syncopate.variable} font-sans flex min-h-screen flex-col`}>
        <Providers>
          <div className="flex-1 w-full relative">
            {children}
            <Toaster position="bottom-right" richColors />
          </div>
        </Providers>
      </body>
    </html>
  );
}
