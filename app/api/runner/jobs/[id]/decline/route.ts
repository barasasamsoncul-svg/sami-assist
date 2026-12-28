import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import {
  offerNextRunner,
  type AutomaticDispatchResult,
} from "@/apps/runner/server/automatic-dispatch";
import { scheduleAutomaticDispatchWake } from "@/apps/runner/server/dispatch-wake";
import {
  createDeclinePostHandler,
  type DeclineRouteDependencies,
} from "@/apps/runner/server/runner-decline-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const productionDependencies: DeclineRouteDependencies = {
  authenticate: authenticateRunner,
  connect: databasePool,
  offerNext: offerNextRunner,
  scheduleWake: scheduleAutomaticDispatchWake,
};

export const POST = createDeclinePostHandler(productionDependencies);
