import { redirect } from "next/navigation";
import { authenticateAdmin } from "@/apps/admin/server/auth";
import TransportPricingPage from "@/apps/admin/features/transport-pricing/TransportPricingPage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function TransportPricingRoute() {
  const auth = await authenticateAdmin();

  if (auth.response || !auth.user) {
    redirect("/admin/login");
  }

  return <TransportPricingPage />;
}