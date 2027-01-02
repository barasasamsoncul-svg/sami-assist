import { redirect } from "next/navigation";

import PaymentProvidersPage from "@/apps/admin/features/payments/PaymentProvidersPage";
import { authenticateAdmin } from "@/apps/admin/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function AdminPaymentsRoute() {
  const auth = await authenticateAdmin();
  if (auth.response || !auth.user) redirect("/admin/login");
  return <PaymentProvidersPage />;
}
