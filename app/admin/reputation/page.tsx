import { redirect } from "next/navigation";
import { authenticateAdmin } from "@/apps/admin/server/auth";
import ReputationEventsPage from "@/apps/admin/features/reputation/ReputationEventsPage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ReputationRoute() {
  const auth = await authenticateAdmin();
  if (auth.response || !auth.user) redirect("/admin/login");
  return <ReputationEventsPage />;
}
