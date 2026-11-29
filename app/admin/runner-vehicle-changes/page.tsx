
import { redirect } from "next/navigation";

import { authenticateAdmin } from "@/apps/admin/server/auth";
import RunnerVehicleChangesPage from "@/apps/admin/features/runner-vehicle-changes/RunnerVehicleChangesPage";

export const dynamic = "force-dynamic";

export default async function AdminRunnerVehicleChangesRoute() {
  const auth = await authenticateAdmin();

  if (auth.response || !auth.user) {
    redirect("/admin/login");
  }

  return <RunnerVehicleChangesPage />;
}
