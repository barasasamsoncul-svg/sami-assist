import { redirect } from "next/navigation";
import { authenticateAdmin } from "@/apps/admin/server/auth";
import SupportInboxPage from "@/apps/admin/features/support/SupportInboxPage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function AdminSupportRoute() {
  const auth = await authenticateAdmin();
  if (auth.response || !auth.user) redirect("/admin/login");
  return <SupportInboxPage />;
}
