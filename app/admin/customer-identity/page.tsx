import { redirect } from "next/navigation";

import { authenticateAdmin } from "@/apps/admin/server/auth";
import CustomerIdentityReviewPage from "@/apps/admin/features/customer-identity/CustomerIdentityReviewPage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function AdminCustomerIdentityRoute() {
  const auth = await authenticateAdmin();

  if (auth.response || !auth.user) {
    redirect("/admin/login");
  }

  return <CustomerIdentityReviewPage />;
}
