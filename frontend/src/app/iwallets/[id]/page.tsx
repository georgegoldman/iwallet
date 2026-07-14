import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { AnimatedHoverText } from "@/components/animated-hover-text";
import { HashText } from "@/components/hash-text";
import { IWalletProfile } from "@/components/iwallet-profile";
import { getActivity, getProfile } from "@/lib/sui-client";

export default async function IWalletDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { id } = await params;
  const search = await searchParams;
  const tab = typeof search.tab === "string" ? search.tab : "Agent";
  const [profile, activity] = await Promise.all([
    getProfile(id),
    getActivity(id),
  ]);

  // if (!profile) {
  //   return (
  //     <AppShell
  //       eyebrow="iWallet"
  //       title="Not found"
  //       description="This identity object could not be read from Sui."
  //     >
  //       <section className="border-border bg-surface rounded-[2.4rem] border p-7">
  //         <p className="text-muted text-sm">
  //           No <code className="text-ink">IIdentity</code> object exists at{" "}
  //           <HashText value={id} chars={10} /> on the configured network.
  //         </p>
  //         <Link
  //           href="/iwallets"
  //           data-hover-trigger
  //           className="bg-elevated text-ink hover:text-accent mt-5 inline-flex rounded-full px-5 py-2.5 text-sm font-semibold"
  //         >
  //           <AnimatedHoverText>Back to iWallets</AnimatedHoverText>
  //         </Link>
  //       </section>
  //     </AppShell>
  //   );
  // }

  if (!profile) {
    return (
      <AppShell>
        <p className="text-muted py-16 text-center text-sm">
          iWallet not found.
        </p>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <IWalletProfile profile={profile} activity={activity} activeTab={tab} />
    </AppShell>
  );
}
