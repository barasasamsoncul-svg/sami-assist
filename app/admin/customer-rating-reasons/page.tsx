import { redirect } from "next/navigation";
import { authenticateAdmin } from "@/apps/admin/server/auth";
import CustomerRatingReasonsPage from "@/apps/admin/features/customer-rating-reasons/CustomerRatingReasonsPage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function CustomerRatingReasonsRoute() {
  const auth = await authenticateAdmin();

  if (auth.response || !auth.user) {
    redirect("/admin/login");
  }

  return <CustomerRatingReasonsPage />;
}