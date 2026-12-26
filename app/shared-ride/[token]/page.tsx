import type { Metadata } from "next";
import SharedRideTrackingPage from "@/apps/website/features/errands/components/SharedRideTrackingPage";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "SaMi Live Ride",
  description: "View a shared SaMi live delivery map.",
  robots: {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  },
};

export default async function SharedRidePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <SharedRideTrackingPage token={token} />;
}
