import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer messages are persisted in the receiving Runner inbox", () => {
  const source = read("../app/api/customer/errands/[id]/messages/route.ts");
  const start = source.indexOf("INSERT INTO public.runner_notifications");
  assert.notEqual(start, -1, "Customer message route must write to Runner inbox");
  const insert = source.slice(start, source.indexOf(");", start));
  assert.match(insert, /runner_id/);
  assert.match(source.slice(start, start + 1600), /job\.runner_id/);
});

test("Runner messages are persisted in the receiving Customer inbox", () => {
  const source = read("../app/api/runner/jobs/[id]/messages/route.ts");
  const start = source.indexOf("INSERT INTO public.notifications");
  assert.notEqual(start, -1, "Runner message route must write to Customer inbox");
  const insert = source.slice(start, source.indexOf(");", start));
  assert.match(insert, /user_id/);
  assert.match(source.slice(0, start), /const customerId = customerResult\.rows\[0\]\?\.customer_id/);
  assert.match(source.slice(start, start + 1600), /customerId/);
});

for (const [name, path] of [
  ["Customer", "../apps/mobile/src/features/notifications/CustomerPushNotificationRegistration.tsx"],
  ["Runner", "../apps/runner/src/features/notifications/RunnerPushNotificationRegistration.tsx"],
]) {
  test(`${name} displays server-delivered missed-call notifications`, () => {
    const source = read(path);
    const start = source.indexOf("const isCallControlPush");
    assert.notEqual(start, -1);
    const end = source.indexOf(";", start);
    const predicate = source.slice(start, end);
    assert.doesNotMatch(predicate, /voice_call_missed/);
  });
}

test("missed-call push carries local visibility metadata and waits for all delivery attempts", () => {
  const source = read("../lib/notifications/voice-call-push.ts");
  assert.match(source, /type: "voice_call_missed",[\s\S]{0,120}localCallAlert: "true"/);
  assert.match(source, /throwOnError: true/);
  assert.match(source, /Promise\.allSettled\(\[\.\.\.clearAlerts, missedCallAlert\]\)/);
});

for (const app of ["mobile", "runner"]) {
  test(`${app} iOS VoIP module is CocoaPods-linkable`, () => {
    const podspec = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoip.podspec`);
    const moduleConfig = read(`../apps/${app}/modules/sami-voip/expo-module.config.json`);
    assert.match(podspec, /s\.name = 'SaMiVoip'/);
    assert.match(podspec, /ExpoModulesCore/);
    assert.match(podspec, /CallKit/);
    assert.match(podspec, /PushKit/);
    assert.match(moduleConfig, /SaMiVoipModule/);
    assert.match(moduleConfig, /SaMiVoipAppDelegateSubscriber/);
  });

  test(`${app} CallKit actions are retained until JavaScript acknowledges them`, () => {
    const manager = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoipCallManager.swift`);
    const module = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoipModule.swift`);
    const bridge = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx"
        : "../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx",
    );
    assert.match(manager, /func pendingCallActions\(\)/);
    assert.match(manager, /func acknowledgeCallAction\(_ actionId: String\)/);
    assert.match(manager, /actions\.filter \{ \$0\["actionId"\] != actionId \}/);
    assert.match(module, /Function\("getPendingCallActions"\)/);
    assert.match(module, /Function\("acknowledgeCallAction"\)/);
    assert.match(bridge, /acknowledgeNativeVoipCallAction\(action\.actionId\)/);
    assert.match(bridge, /await apiRequest/);
    assert.match(bridge, /audio_activated/);
    assert.match(bridge, /audio_deactivated/);
  });
}

test("Customer logout retains a server-side Expo token cleanup fallback", () => {
  const registration = read("../apps/mobile/src/features/notifications/CustomerPushNotificationRegistration.tsx");
  const account = read("../apps/mobile/app/(app)/account.tsx");
  const dispatch = read("../app/api/dispatch/route.ts");
  assert.match(registration, /SecureStore\.setItemAsync\(PUSH_TOKEN_KEY, token\)/);
  assert.match(registration, /getCustomerPushTokenForLogout/);
  assert.match(account, /expoPushToken: expoPushToken \|\| null/);
  assert.match(dispatch, /UPDATE public\.notification_push_devices/);
  assert.match(dispatch, /account_type = 'customer'/);
});


test("answering a call clears only the ringing alert and never ends an active CallKit call", () => {
  const push = read("../lib/notifications/voice-call-push.ts");
  assert.match(push, /call\.status === "active"[\s\S]{0,120}"incoming_voice_call_answered"/);
  assert.match(push, /"incoming_voice_call_cancelled"/);
  for (const path of [
    "../apps/mobile/src/features/notifications/CustomerCallNotificationTask.ts",
    "../apps/runner/src/features/notifications/RunnerCallNotificationTask.ts",
    "../apps/mobile/src/features/errands/CustomerIncomingVoiceCallListener.tsx",
    "../apps/runner/src/features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /incoming_voice_call_answered/);
    assert.match(source, /markNativeCallConnected\(callId\)/);
    assert.match(source, /endNativeCall\(callId, "remoteEnded"\)/);
  }
});

test("incoming call invitations use a durable per-platform delivery queue", () => {
  const queue = read("../lib/notifications/voice-call-invitation-queue.ts");
  const delivery = read("../lib/notifications/voice-call-invitation-delivery.ts");
  const consumer = read("../app/api/queues/voice-call-invitation/route.ts");
  const vercel = read("../vercel.json");
  for (const path of [
    "../app/api/customer/errands/[id]/voice-call/route.ts",
    "../app/api/runner/jobs/[id]/voice-call/route.ts",
  ]) {
    const source = read(path);
    assert.match(source, /enqueueVoiceCallInvitation\(call\.id, callerName\)/);
    assert.match(source, /runner_job_voice_call_deliveries/);
    assert.doesNotMatch(source, /sendExpoPushToAccount\(\{/);
    assert.doesNotMatch(source, /sendApnsVoipCallToAccount\(\{/);
  }
  assert.match(queue, /sami-voice-call-invitation/);
  assert.match(queue, /idempotencyKey/);
  assert.match(delivery, /updateDelivery\(callId, platform, "delivered"\)/);
  assert.match(delivery, /updateDelivery\(callId, platform, "failed", message\)/);
  assert.match(delivery, /"unavailable"/);
  assert.match(delivery, /throw new Error/);
  assert.match(consumer, /deliverVoiceCallInvitation/);
  assert.match(vercel, /sami-voice-call-invitation/);
});

test("strict incoming-call push delivery does not silently accept missing devices or APNs failures", () => {
  const expo = read("../lib/notifications/expo-push.ts");
  const apns = read("../lib/notifications/apns-voip.ts");
  assert.match(expo, /if \(input\.throwOnError\)[\s\S]{0,120}No active Expo push device/);
  assert.match(apns, /throwOnError\?: boolean/);
  assert.match(apns, /No active APNs VoIP device/);
  assert.match(apns, /if \(input\.throwOnError\) throw cause/);
});

test("both participants lose message and call access when either errand lifecycle closes", () => {
  const customerMessages = read("../app/api/customer/errands/[id]/messages/route.ts");
  const customerCalls = read("../app/api/customer/errands/[id]/voice-call/route.ts");
  const runnerMessages = read("../app/api/runner/jobs/[id]/messages/route.ts");
  const runnerCalls = read("../app/api/runner/jobs/[id]/voice-call/route.ts");
  for (const source of [customerMessages, customerCalls, runnerMessages, runnerCalls]) {
    assert.match(source, /status IN \('assigned', 'accepted', 'in_progress'\)/);
    assert.doesNotMatch(source, /status IN \([^)]*'completion_submitted'\)/);
  }
  assert.match(customerMessages, /status IN \('accepted', 'in_progress'\)/);
  assert.match(customerCalls, /status IN \([\s\S]{0,120}'in_progress'/);
  assert.match(customerMessages, /status IN \('assigned', 'accepted', 'in_progress'\)/);
});

test("message inboxes hide historical entries after either lifecycle record completes", () => {
  const customerInbox = read("../app/api/dispatch/route.ts");
  const runnerInbox = read("../app/api/runner/notifications/route.ts");
  assert.match(customerInbox, /kind <> 'message'[\s\S]{0,180}entity_id = ANY/);
  assert.match(customerInbox, /public\.runner_jobs[\s\S]{0,180}status IN/);
  assert.match(runnerInbox, /kind <> 'message'[\s\S]{0,180}runner_job_id = ANY/);
  assert.match(runnerInbox, /public\.errands[\s\S]{0,180}status IN/);
});

test("Customer and Runner notification entry points are connected", () => {
  const customerHome = read("../apps/mobile/app/(app)/index.tsx");
  const runnerChrome = read("../apps/runner/src/components/RunnerDashboardChrome.tsx");
  const runnerNavigation = read("../apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts");
  assert.match(customerHome, /loadUnreadNotifications/);
  assert.match(customerHome, /unreadNotifications=\{unreadNotifications\}/);
  assert.match(runnerChrome, /title="Notifications"/);
  assert.match(runnerNavigation, /section === "notifications"/);
  assert.match(runnerNavigation, /router\.push\("\/\(app\)\/notifications"/);
});

test("message retries reuse a unique client message ID across the Runner database and inbox", () => {
  const migration = read("../apps/runner/database/migrations/2026-12-24-runner-communication-reliability.sql");
  const customerApi = read("../app/api/customer/errands/[id]/messages/route.ts");
  const runnerApi = read("../app/api/runner/jobs/[id]/messages/route.ts");
  const customerUi = read("../apps/mobile/app/(app)/errand/[id]/messages.tsx");
  const runnerUi = read("../apps/runner/app/(app)/errand/[id]/messages.tsx");
  const clientHelper = read("../apps/mobile/src/features/errands/customer-runner-messaging.ts");
  assert.match(migration, /client_message_id text/);
  assert.match(migration, /runner_job_messages_client_request_unique/);
  for (const source of [customerApi, runnerApi]) {
    assert.match(source, /payload\.clientMessageId/);
    assert.match(source, /ON CONFLICT \([\s\S]{0,180}client_message_id/);
    assert.match(source, /client_message_id = \$3/);
  }
  assert.match(clientHelper, /clientMessageId: string/);
  assert.match(customerUi, /pendingMessageSubmissionRef/);
  assert.match(customerUi, /sendCustomerRunnerMessage\(errandId, message, clientMessageId\)/);
  assert.match(runnerUi, /pendingMessageSubmissionRef/);
  assert.match(runnerUi, /body: \{ message, clientMessageId \}/);
});

test("Android call decline is persisted before dismissing and retried on resume", () => {
  for (const app of ["mobile", "runner"]) {
    const store = read(`../apps/${app}/src/features/notifications/pending-call-declines.ts`);
    const task = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerCallNotificationTask.ts"
        : "../apps/runner/src/features/notifications/RunnerCallNotificationTask.ts",
    );
    const navigation = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerNotificationNavigation.tsx"
        : "../apps/runner/src/features/notifications/RunnerNotificationNavigation.tsx",
    );
    assert.match(store, /SecureStore\.setItemAsync/);
    assert.match(task, /await enqueuePendingCallDecline/);
    assert.match(navigation, /getPendingCallDeclines/);
    assert.match(navigation, /acknowledgePendingCallDecline/);
    assert.match(navigation, /setTimeout/);
    assert.match(navigation, /state === "active"/);
  }
});

test("Runner Mapbox CocoaPods specification name matches its podspec filename", () => {
  const podspec = read("../apps/runner/modules/sami-mapbox/ios/SaMiMapbox.podspec");
  assert.match(podspec, /s\.name\s*=\s*'SaMiMapbox'/);
  assert.doesNotMatch(podspec, /s\.name\s*=\s*'sami-mapbox'/);
});


test("completion revokes live calls and sends cancellation to both participants", () => {
  const customer = read("../app/api/customer/errands/[id]/voice-call/route.ts");
  const runner = read("../app/api/runner/jobs/[id]/voice-call/route.ts");
  for (const source of [customer, runner]) {
    assert.match(source, /SET status = 'ended'[\s\S]{0,260}status IN \('ringing', 'active'\)/);
    assert.match(source, /notifyVoiceCallClearedToParticipants\(/);
    assert.match(source, /status: "ended"/);
  }
});

test("legacy Customer Messages page lists only active assigned errands", () => {
  const source = read("../apps/mobile/app/(app)/messages.tsx");
  assert.match(source, /"assigned", "accepted", "in_progress"/);
  assert.doesNotMatch(source, /"completion_submitted"\]\.includes\(item\.status\)/);
  assert.match(source, /Boolean\(item\.provider_id\)/);
});

test("Customer live-tracking quick-message composer sends an idempotency key", () => {
  const source = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(source, /pendingRunnerQuickMessageRef/);
  assert.match(source, /sendCustomerRunnerMessage\(id, message, submission\.id\)/);
});


test("Runner completion submission closes both message and call permissions immediately", () => {
  const lifecycle = read("../app/api/customer/errands/[id]/lifecycle/route.ts");
  const customerMessages = read("../app/api/customer/errands/[id]/messages/route.ts");
  const customerCalls = read("../app/api/customer/errands/[id]/voice-call/route.ts");
  const runnerMessages = read("../app/api/runner/jobs/[id]/messages/route.ts");
  const runnerCalls = read("../app/api/runner/jobs/[id]/voice-call/route.ts");
  assert.match(lifecycle, /const canContactRunner =/);
  assert.match(lifecycle, /typedStatus !== "completion_submitted"/);
  assert.match(lifecycle, /errand\.runner_job_status !== "completed"/);
  assert.match(lifecycle, /canMessage: canContactRunner/);
  assert.match(lifecycle, /canCall: canContactRunner/);
  for (const source of [customerMessages, customerCalls, runnerMessages, runnerCalls]) {
    assert.doesNotMatch(source, /status IN \([^)]*'completion_submitted'\)/);
  }
});


test("Runner submit_completion atomically ends active voice calls before responding", () => {
  const source = read("../app/api/runner/jobs/[id]/status/route.ts");
  assert.match(source, /if \(transition\.toStatus === "completed"\)/);
  assert.match(source, /UPDATE public\.runner_job_voice_calls[\s\S]{0,260}SET[\s\S]{0,120}status = 'ended'/);
  assert.match(source, /status IN \('ringing', 'active'\)/);
  assert.match(source, /endedVoiceCalls\.push\(\.\.\.endedCalls\.rows\)/);
  assert.match(source, /await client\.query\("COMMIT"\)[\s\S]{0,500}notifyVoiceCallClearedToParticipants/);
});
