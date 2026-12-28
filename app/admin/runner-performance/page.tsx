import { redirect } from "next/navigation";
import { authenticateAdmin } from "@/apps/admin/server/auth";
import RunnerPerformancePage from "@/apps/admin/features/runner-performance/RunnerPerformancePage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function RunnerPerformanceRoute() {
  const auth = await authenticateAdmin();
  if (auth.response || !auth.user) redirect("/admin/login");
  return <RunnerPerformancePage />;
}
