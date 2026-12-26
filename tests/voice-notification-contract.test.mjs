import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer messages atomically create a durable Runner notification outbox record", () => {
  const source = read("../app/api/customer/errands/[id]/messages/route.ts");
  const delivery = read("../lib/notifications/message-notification-delivery.ts");
  assert.match(source, /active_job AS/);
  assert.match(source, /FOR UPDATE/);
  assert.match(source, /runner_job_message_notification_outbox/);
  assert.match(delivery, /INSERT INTO public\.runner_notifications/);
  assert.match(delivery, /message\.sender_type === "customer" \? "runner" : "customer"/);
  assert.match(delivery, /message\.runner_id/);
  assert.match(delivery, /source_message_id/);
});
test("Runner messages atomically create a durable Customer notification outbox record", () => {
  const source = read("../app/api/runner/jobs/[id]/messages/route.ts");
  const delivery = read("../lib/notifications/message-notification-delivery.ts");
  assert.match(source, /active_job AS/);
  assert.match(source, /FOR UPDATE/);
  assert.match(source, /runner_job_message_notification_outbox/);
  assert.match(delivery, /INSERT INTO public\.notifications/);
  assert.match(delivery, /message\.sender_type === "customer" \? "runner" : "customer"/);
  assert.match(delivery, /customer\.customer_id/);
  assert.match(delivery, /source_message_id/);
});
test("message notification delivery retries when the recipient has no active push device", () => {
  const delivery = read("../lib/notifications/message-notification-delivery.ts");
  const push = read("../lib/notifications/expo-push.ts");

  // The delivery worker must always call Expo with strict error propagation.
  // No registered device is a retryable delivery failure, not success.
  assert.doesNotMatch(delivery, /const device = await customerQuery/);
  assert.match(
    delivery,
    /await sendExpoPushToAccount\(\{[\s\S]*?throwOnError: true,[\s\S]*?\}\);/,
  );
  assert.match(
    delivery,
    /catch \(cause\) \{[\s\S]*?await retryOutbox\(messageId, cause\)[\s\S]*?throw cause;/,
  );
  assert.match(
    push,
    /if \(devices\.rows\.length === 0\)[\s\S]*?if \(input\.throwOnError\)[\s\S]*?throw new Error\("No active Expo push device/,
  );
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

test("missed calls create durable in-app inbox entries without relying on iOS state pushes", () => {
  const source = read("../lib/notifications/voice-call-push.ts");
  const migration = read("../database/migrations/2026-12-24-voice-call-missed-inbox.sql");
  assert.match(source, /public\.notifications[\s\S]{0,320}source_call_id/);
  assert.match(source, /public\.runner_notifications[\s\S]{0,320}source_call_id/);
  assert.match(source, /sendAndroidStateToAccount/);
  assert.doesNotMatch(source, /sendApnsVoipCallToAccount|public\.voip_push_devices/);
  assert.match(migration, /notifications_source_call_id_unique/);
  assert.match(migration, /runner_notifications_source_call_id_unique/);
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


test("answering a call is reconciled by call state without sending a second VoIP push", () => {
  const push = read("../lib/notifications/voice-call-push.ts");
  const customerCall = read("../apps/mobile/src/features/errands/customer-voice-call.ts");
  const runnerCall = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
  // Android retains a data-only cancellation event; iOS state delivery must
  // not use the APNs VoIP sender.
  assert.match(push, /incoming_voice_call_cancelled/);
  assert.doesNotMatch(push, /sendApnsVoipCallToAccount|public\.voip_push_devices/);
  for (const source of [customerCall, runnerCall]) {
    assert.match(source, /async function pollCallState\(\)/);
    assert.match(source, /action: "answer"/);
    assert.match(source, /endNativeCall\(/);
    assert.match(source, /sync\.call/);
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
    assert.match(source, /deliverVoiceCallInvitation\(call\.id, callerName\)/);
    assert.match(source, /short retries are scheduled/);
    assert.match(source, /runner_job_voice_call_deliveries/);
    assert.doesNotMatch(source, /sendExpoPushToAccount\(\{/);
    assert.doesNotMatch(source, /sendApnsVoipCallToAccount\(\{/);
  }
  assert.match(queue, /sami-voice-call-invitation/);
  assert.doesNotMatch(queue, /idempotencyKey/);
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
    assert.match(source, /client_message_id = \$[67]/);
    assert.match(source, /runner_job_message_notification_outbox/);
  }
  assert.match(clientHelper, /clientMessageId: string/);
  assert.match(customerUi, /pendingMessageSubmissionRef/);
  assert.match(customerUi, /sendCustomerRunnerMessage\(errandId, message, clientMessageId\)/);
  assert.match(runnerUi, /pendingMessageSubmissionRef/);
  assert.match(runnerUi, /body: \{ message, clientMessageId \}/);
});

test("incoming call notification taps open the call screen without accepting or declining", () => {
  for (const app of ["mobile", "runner"]) {
    const navigation = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerNotificationNavigation.tsx"
        : "../apps/runner/src/features/notifications/RunnerNotificationNavigation.tsx",
    );
    const task = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerCallNotificationTask.ts"
        : "../apps/runner/src/features/notifications/RunnerCallNotificationTask.ts",
    );
    const registration = read(
      app === "mobile"
        ? "../apps/mobile/src/features/notifications/CustomerPushNotificationRegistration.tsx"
        : "../apps/runner/src/features/notifications/RunnerPushNotificationRegistration.tsx",
    );
    const incomingStart = navigation.indexOf('if (data?.type === "incoming_voice_call")');
    const incomingEnd = navigation.indexOf('if (\n        action === Notifications.DEFAULT_ACTION_IDENTIFIER', incomingStart);
    assert.ok(incomingStart >= 0 && incomingEnd > incomingStart);
    const incomingNavigation = navigation.slice(incomingStart, incomingEnd);
    assert.match(incomingNavigation, /acceptIncoming: "0"/);
    assert.doesNotMatch(incomingNavigation, /action: "answer"|action: "reject"/);
    assert.match(registration, /identifier: "open_call"/);
    assert.doesNotMatch(registration, /identifier: "answer"|identifier: "decline"/);
    assert.match(task, /Leave call notification taps to the foreground navigation bridge/);
    assert.match(task, /task\.data\.type === "incoming_voice_call"[\s\S]*?return;/);
  }
});

test("incoming call screens use an explicit in-screen swipe to accept or decline", () => {
  const customerScreen = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  const customerVoice = read("../apps/mobile/src/features/errands/customer-voice-call.ts");
  const runnerScreen = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");

  assert.match(customerScreen, /isIncomingPending/);
  assert.match(customerScreen, /gesture\.dx >= 64/);
  assert.match(customerScreen, /gesture\.dx <= -64/);
  assert.match(customerScreen, /voiceCall\.rejectIncomingCall\(\)/);
  assert.match(customerVoice, /if \(isIncomingCall && !acceptIncoming\)/);
  assert.ok(
    customerVoice.indexOf("if (isIncomingCall && !acceptIncoming)") <
      customerVoice.indexOf("await requestMicrophonePermission()"),
  );
  assert.match(runnerScreen, /isIncomingPending/);
  assert.match(runnerScreen, /gesture\.dx >= 64/);
  assert.match(runnerScreen, /gesture\.dx <= -64/);
  assert.match(runnerScreen, /rejectIncomingCall\(\)/);
  assert.match(runnerScreen, /if \(activeIncomingCallId && !userAcceptedIncoming\)/);
  assert.ok(
    runnerScreen.indexOf("if (activeIncomingCallId && !userAcceptedIncoming)") <
      runnerScreen.indexOf("await requestMicrophonePermission()"),
  );
});

test("both call screens retrieve and render the other participant's profile photo", () => {
  const customerScreen = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  const runnerScreen = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
  const runnerPhotoApi = read("../app/api/customer/errands/[id]/runner-photo/route.ts");
  const customerPhotoApi = read("../app/api/runner/jobs/[id]/customer-photo/route.ts");

  assert.match(customerScreen, /\/runner-photo/);
  assert.match(customerScreen, /source=\{\{ uri: runnerAvatarUrl \}\}/);
  assert.match(runnerScreen, /\/customer-photo/);
  assert.match(runnerScreen, /source=\{\{ uri: customerAvatarUrl \}\}/);
  assert.match(runnerPhotoApi, /document_type = 'profile_photo'/);
  assert.match(runnerPhotoApi, /review_status = 'approved'/);
  assert.match(customerPhotoApi, /authenticateRunner/);
  assert.match(customerPhotoApi, /isCustomerAvatarKey/);
  assert.match(customerPhotoApi, /status IN \('accepted', 'in_progress'\)/);
});

test("Runner Mapbox CocoaPods specification name matches its podspec filename", () => {
  const podspec = read("../apps/runner/modules/sami-mapbox/ios/SaMiMapbox.podspec");
  assert.match(podspec, /s\.name\s*=\s*'SaMiMapbox'/);
  assert.doesNotMatch(podspec, /s\.name\s*=\s*'sami-mapbox'/);
});


test("completion and lifecycle revocation persist call-state work for retry", () => {
  const customer = read("../app/api/customer/errands/[id]/voice-call/route.ts");
  const runner = read("../app/api/runner/jobs/[id]/voice-call/route.ts");
  const completion = read("../app/api/runner/jobs/[id]/status/route.ts");
  for (const source of [customer, runner]) {
    assert.match(source, /SET status = 'ended'[\s\S]{0,260}status IN \('ringing', 'active'\)/);
    assert.match(source, /enqueueVoiceCallState\(call\.id, "ended"/);
    assert.match(source, /runner_job_voice_call_state_outbox/);
  }
  assert.match(completion, /enqueueVoiceCallState\(call\.id, "ended"/);
  assert.match(completion, /runner_job_voice_call_state_outbox/);
});
test("Customer global Messages includes active automatic SaMi Runner assignments", () => {
  const source = read("../apps/mobile/app/(app)/messages.tsx");
  const dispatch = read("../app/api/dispatch/route.ts");
  assert.match(source, /"assigned", "accepted", "in_progress"/);
  assert.doesNotMatch(source, /"completion_submitted"\]\.includes\(item\.status\)/);
  assert.match(source, /hasActiveSaMiRunner/);
  assert.match(source, /item\.runner_ref/);
  assert.match(source, /item\.runner_job_status/);
  assert.match(source, /runner_name \|\| item\.provider_name/);
  assert.match(dispatch, /customer_runner_assignment_projection/);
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


test("Runner submit_completion atomically persists the durable call-state outbox", () => {
  const source = read("../app/api/runner/jobs/[id]/status/route.ts");
  assert.match(source, /if \(transition\.toStatus === "completed"\)/);
  assert.match(source, /UPDATE public\.runner_job_voice_calls[\s\S]{0,260}SET[\s\S]{0,120}status = 'ended'/);
  assert.match(source, /status IN \('ringing', 'active'\)/);
  assert.match(source, /endedVoiceCalls\.push\(\.\.\.endedCalls\.rows\)/);
  assert.match(source, /enqueueVoiceCallState\(call\.id, "ended"/);
  assert.match(source, /runner_job_voice_call_state_outbox/);
});


test("message notifications use an idempotent durable outbox and scheduled recovery", () => {
  const migration = read("../apps/runner/database/migrations/2026-12-24-runner-communication-reliability.sql");
  const queue = read("../lib/notifications/message-notification-queue.ts");
  const delivery = read("../lib/notifications/message-notification-delivery.ts");
  const recovery = read("../app/api/internal/message-notification-recovery/route.ts");
  const consumer = read("../app/api/queues/message-notification/route.ts");
  const vercel = read("../vercel.json");
  assert.match(migration, /runner_job_message_notification_outbox/);
  assert.match(migration, /message_id uuid PRIMARY KEY/);
  assert.match(queue, /idempotencyKey/);
  assert.match(delivery, /source_message_id/);
  assert.match(delivery, /throwOnError: true/);
  assert.match(delivery, /collapseId/);
  assert.match(recovery, /FOR UPDATE SKIP LOCKED/);
  assert.match(consumer, /deliverMessageNotification/);
  assert.match(vercel, /sami-message-notification/);
});

test("call-state notifications use a durable outbox and scheduled recovery", () => {
  const migration = read("../apps/runner/database/migrations/2026-12-24-runner-communication-reliability.sql");
  const queue = read("../lib/notifications/voice-call-state-queue.ts");
  const delivery = read("../lib/notifications/voice-call-push.ts");
  const recovery = read("../app/api/internal/voice-call-state-recovery/route.ts");
  const consumer = read("../app/api/queues/voice-call-state/route.ts");
  const vercel = read("../vercel.json");
  assert.match(migration, /runner_job_voice_call_state_outbox/);
  assert.match(queue, /persistOutbox/);
  assert.match(delivery, /delivery_status = 'processing'/);
  assert.match(delivery, /delivery_status = 'delivered'/);
  assert.match(delivery, /delivery_status = 'pending'/);
  assert.match(recovery, /FOR UPDATE SKIP LOCKED/);
  assert.match(consumer, /deliverVoiceCallStateNotification/);
  assert.match(vercel, /sami-voice-call-state/);
});

test("CallKit answer action is acknowledged only after the server answer succeeds", () => {
  for (const [bridgePath, callPath] of [
    ["../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx", "../apps/mobile/src/features/errands/customer-voice-call.ts"],
    ["../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx", "../apps/runner/app/(app)/errand/[id]/voice-call.tsx"],
  ]) {
    const bridge = read(bridgePath);
    const call = read(callPath);
    assert.match(bridge, /routedAnswerActionsRef/);
    assert.match(bridge, /action\.action === "answer"/);
    assert.match(call, /await apiRequest/);
    assert.match(call, /acknowledgeNativeVoipCallAction\(action\.actionId\)/);
    const answerRequest = call.indexOf('action: "answer"');
    const acknowledgement = call.indexOf("acknowledgeNativeVoipCallAction", answerRequest);
    assert.ok(answerRequest >= 0 && acknowledgement > answerRequest);
  }
});

test("all-invalid Expo and APNs token batches are not counted as accepted delivery", () => {
  const expo = read("../lib/notifications/expo-push.ts");
  const apns = read("../lib/notifications/apns-voip.ts");
  assert.match(expo, /acceptedTickets === 0/);
  assert.match(apns, /acceptedDevices === 0/);
});

test("Customer and Runner message composers use Android and iOS keyboard avoidance", () => {
  for (const path of [
    "../apps/mobile/app/(app)/errand/[id]/messages.tsx",
    "../apps/runner/app/(app)/errand/[id]/messages.tsx",
  ]) {
    const screen = read(path);
    assert.match(screen, /KeyboardAvoidingView/);
    assert.match(screen, /Platform\.OS === "ios" \? "padding" : "height"/);
    assert.match(screen, /keyboardDismissMode=/);
    assert.match(screen, /keyboardShouldPersistTaps="handled"/);
    assert.match(screen, /accessibilityLabel="Write a message/);
  }
  for (const path of ["../apps/mobile/app.json", "../apps/runner/app.json"]) {
    const config = read(path);
    assert.match(config, /"softwareKeyboardLayoutMode"\s*:\s*"resize"/);
  }
});


test("Runner dashboard logout deactivates both Expo and VoIP device tokens", () => {
  const dashboard = read("../apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts");
  const section = read("../apps/runner/app/(app)/runner-section.tsx");
  assert.match(dashboard, /unregisterRunnerPushToken\(\)/);
  assert.match(dashboard, /getNativeVoipRegistration\(\)/);
  assert.match(dashboard, /voipPushToken: voipRegistration\.token/);
  assert.match(dashboard, /voipEnvironment: voipRegistration\.environment/);
  assert.match(section, /getNativeVoipRegistration\(\)/);
});

test("resumed call reconciliation can retrieve terminal call state after lifecycle closes", () => {
  const customerRoute = read("../app/api/customer/errands/[id]/voice-call/route.ts");
  const runnerRoute = read("../app/api/runner/jobs/[id]/voice-call/route.ts");
  for (const source of [customerRoute, runnerRoute]) {
    assert.match(source, /if \(callId\)[\s\S]{0,3000}call: endedCall\.rows\[0\] \? serializeCall/);
    assert.match(source, /signals: \[\]/);
  }
});

test("active CallKit records have a distinct native data type", () => {
  for (const app of ["mobile", "runner"]) {
    const source = read(`../apps/${app}/modules/sami-voip/src/index.ts`);
    assert.match(source, /export type SaMiVoipCallRecord/);
    assert.match(source, /getActiveCalls\(\): SaMiVoipCallRecord\[\]/);
  }
});


test("Customer and Runner call screens provide consistent in-call messaging and minimize labels", () => {
  const customer = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  const runner = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
  assert.match(customer, /accessibilityLabel="Minimize call"/);
  assert.match(customer, /accessibilityLabel="Open Runner messages"/);
  assert.match(runner, /accessibilityLabel="Minimize call"/);
  assert.match(runner, /accessibilityLabel="Open Customer messages"/);
  assert.match(runner, /pathname: "\/\(app\)\/errand\/\[id\]\/messages"/);
});

test("Customer notifications use the saved theme palette and StatusBar style", () => {
  const source = read("../apps/mobile/app/(app)/notifications.tsx");
  assert.match(source, /useSaMiTheme\(\)/);
  assert.match(source, /mode === "dark" \? "light-content" : "dark-content"/);
  assert.match(source, /backgroundColor:item\.read_at\?colors\.white:colors\.blueSoft/);
  assert.doesNotMatch(source, /"#F1F5FF"/);
});

test("legacy Customer dispatch communication is restricted to active errand lifecycle", () => {
  const dispatch = read("../app/api/dispatch/route.ts");
  assert.match(dispatch, /if \(action === "callSync"\)[\s\S]{0,2400}\["assigned", "accepted", "in_progress"\]/);
  assert.match(dispatch, /if \(action === "errandDetail"\)[\s\S]{0,1600}\["assigned", "accepted", "in_progress"\][\s\S]{0,500}Promise\.resolve\(\{ rows: \[\] \}\)/);
  assert.match(dispatch, /JOIN errands e ON e\.id=c\.errand_id WHERE c\.id=\$1/);
  assert.match(dispatch, /errand_status\)\) return error\("This errand is no longer active for messaging or calling\."/);
  assert.match(dispatch, /const canParticipate = Boolean\(row &&\s*\["assigned", "accepted", "in_progress"\]/);
  assert.doesNotMatch(dispatch, /completion_submitted.*includes\(row\.status\)/);
});

test("incoming call invitation is published after commit and has durable retry recovery", () => {
  for (const path of [
    "../app/api/customer/errands/[id]/voice-call/route.ts",
    "../app/api/runner/jobs/[id]/voice-call/route.ts",
  ]) {
    const source = read(path);
    const commit = source.indexOf('await client.query("COMMIT")');
    const invitation = source.indexOf("await enqueueVoiceCallInvitation(call.id, callerName)");
    assert.ok(commit >= 0 && invitation > commit, path + " must publish after commit");
    assert.match(source, /runner_job_voice_call_deliveries \(call_id, platform, caller_name\)/);
  }
  const delivery = read("../lib/notifications/voice-call-invitation-delivery.ts");
  const recovery = read("../app/api/internal/voice-call-invitation-recovery/route.ts");
  const platformRecovery = read("../app/api/internal/platform-recovery/route.ts");
  const config = read("../vercel.json");
  assert.match(delivery, /The committed voice call is not visible/);
  assert.match(delivery, /SET status = 'processing'/);
  assert.match(delivery, /locked_until = now\(\) \+ interval '2 minutes'/);
  assert.match(delivery, /status IN \('pending', 'failed'\)/);
  assert.match(recovery, /enqueueVoiceCallInvitation/);
  assert.match(platformRecovery, /recoverVoiceCallInvitations/);
  assert.match(config, /platform-recovery/);
});

test("failed in-app End actions are durably stored and retried on foreground", () => {
  const customer = read("../apps/mobile/src/features/errands/customer-voice-call.ts");
  const runner = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
  for (const source of [customer, runner]) {
    assert.match(source, /enqueuePendingCallEnd/);
    assert.match(source, /acknowledgePendingCallEnd/);
    assert.match(source, /Call end queued for retry/);
    assert.match(source, /could not confirm that the call ended/);
  }
  for (const path of [
    "../apps/mobile/src/features/notifications/CustomerNotificationNavigation.tsx",
    "../apps/runner/src/features/notifications/RunnerNotificationNavigation.tsx",
  ]) {
    const navigation = read(path);
    assert.match(navigation, /getPendingCallEnds/);
    assert.match(navigation, /CALL_NOT_ACTIVE/);
    assert.match(navigation, /processPendingCallEnds\(\)/);
    assert.match(navigation, /state === "active"/);
  }
});

test("iOS PushKit reports according to mustReport and call-state reconciliation avoids follow-up VoIP pushes", () => {
  const push = read("../lib/notifications/voice-call-push.ts");
  const invitation = read("../lib/notifications/voice-call-invitation-delivery.ts");
  assert.doesNotMatch(push, /sendApnsVoipCallToAccount/);
  assert.match(push, /sendAndroidStateToAccount/);
  assert.match(push, /sendExpoPushToAccount/);
  assert.match(invitation, /sendApnsVoipCallToAccount/);
  assert.match(invitation, /incoming_voice_call/);
  assert.doesNotMatch(invitation, /incoming_voice_call_answered|incoming_voice_call_cancelled/);
  for (const app of ["mobile", "runner"]) {
    const native = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoipCallManager.swift`);
    assert.match(native, /metadata: PKVoIPPushMetadata/);
    assert.match(native, /mustReport: metadata\.mustReport/);
    assert.match(native, /if !mustReport && \(terminal \|\| existing\?\["reportedToCallKit"\] == "true"\)/);
    assert.match(native, /provider\.reportNewIncomingCall\(with: uuid, update: update\)/);
    assert.match(native, /terminalCallRetention: TimeInterval = 24 \* 60 \* 60/);
  }
});

test("terminal CallKit Answer actions are acknowledged and malformed stored actions do not loop", () => {
  for (const path of [
    "../apps/mobile/src/features/errands/customer-voice-call.ts",
    "../apps/runner/app/(app)/errand/[id]/voice-call.tsx",
  ]) {
    const screen = read(path);
    assert.match(screen, /if \(isCallUnavailable\(cause\)\)[\s\S]{0,800}acknowledgeNativeVoipCallAction/);
    assert.match(screen, /if \(rejectConfirmed\)[\s\S]{0,300}endNativeCall\([^,]+, "failed"\)/);
  }
  for (const path of [
    "../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx",
    "../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx",
  ]) {
    const bridge = read(path);
    assert.match(bridge, /if \(!action\.callId \|\| !action\.(?:errandId|jobId)\)[\s\S]{0,260}acknowledgeNativeVoipCallAction\(action\.actionId\)/);
    assert.match(bridge, /if \(!action\.callId \|\| !action\.(?:errandId|jobId)\)[\s\S]{0,260}acknowledgeNativeVoipCallAction\(action\.actionId\)/);
  }
});

test("missed-call in-app alerts open the active conversation in both apps", () => {
  const customer = read("../apps/mobile/app/(app)/notifications.tsx");
  const runner = read("../apps/runner/app/(app)/notifications.tsx");
  assert.match(customer, /item\.kind === "message" \|\| item\.kind === "voice_call_missed"/);
  assert.match(customer, /pathname: "\/\(app\)\/errand\/\[id\]\/messages"/);
  assert.match(runner, /item\.kind === "message" \|\| item\.kind === "voice_call_missed"/);
  assert.match(runner, /item\.kind === "message" \|\| item\.kind === "voice_call_missed"[\s\S]{0,180}"\/\(app\)\/errand\/\[id\]\/messages"/);
});

test("Customer and Runner PushKit duplicate invitations preserve original CallKit context and retry failed reporting", () => {
  for (const app of ["mobile", "runner"]) {
    const native = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoipCallManager.swift`);
    assert.match(native, /let existing = storedCalls\(\)\[callId\]/);
    assert.match(native, /existing\["errandId"\] != errandId \|\| existing\["jobId"\] != jobId/);
    assert.match(native, /reportedToCallKit/);
    assert.match(native, /Preserve context so the next at-least-once delivery retries/);
    assert.match(native, /func handleIncomingVoipPush\([\s\S]{0,500}mustReport: Bool/);
  }
});

test("Customer failed End-call keeps the call screen and mini-player context", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  const hook = read("../apps/mobile/src/features/errands/customer-voice-call.ts");
  const endCallStart = screen.indexOf("const endCall=useCallback");
  const endCallEnd = screen.indexOf("\n\nuseFocusEffect", endCallStart);
  const endCall = screen.slice(endCallStart, endCallEnd);
  assert.match(hook, /const finishCall = useCallback\(async \(\): Promise<boolean> =>/);
  assert.match(hook, /return canCloseLocally/);
  assert.match(endCall, /const safelyClosed = await voiceCall\.finishCall\(\)/);
  assert.match(endCall, /if \(!safelyClosed\)\s*\{[\s\S]{0,260}return;/);
  assert.ok(endCall.indexOf("clearCustomerCallMiniPlayer") > endCall.indexOf("if (!safelyClosed)"));
  assert.ok(endCall.indexOf("router.back()") > endCall.indexOf("if (!safelyClosed)"));
});

test("active call mini-player remains reachable when either participant opens chat", () => {
  const customer = read("../apps/mobile/src/features/errands/CustomerCallMiniPlayer.tsx");
  const runnerScreen = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
  assert.match(customer, /pathname === `\/errand\/\$\{player\.errandId\}\/messages`/);
  assert.match(runnerScreen, /const openMessages = useCallback[\s\S]{0,500}setRunnerCallMiniPlayer\(\{ \.\.\.currentCall, minimized: true \}\)/);
});



test("iOS PushKit reports mandatory VoIP pushes and retries failed CallKit presentation", () => {
  for (const path of [
    "../apps/mobile/modules/sami-voip/ios/SaMiVoipCallManager.swift",
    "../apps/runner/modules/sami-voip/ios/SaMiVoipCallManager.swift",
  ]) {
    const source = read(path);
    assert.ok(source.includes("metadata: PKVoIPPushMetadata"));
    assert.ok(source.includes("metadata.mustReport"));
    assert.ok(source.includes('reportNewIncomingCall(with: uuid, update: update)'));
    assert.ok(source.includes("Preserve context so the next at-least-once delivery retries the"));
    assert.ok(source.includes('reportedToCallKit'));
  }
});

test("CallKit Answer waits for actual WebRTC connection before fulfillment", () => {
  for (const path of [
    "../apps/mobile/modules/sami-voip/ios/SaMiVoipCallManager.swift",
    "../apps/runner/modules/sami-voip/ios/SaMiVoipCallManager.swift",
  ]) {
    const source = read(path);
    const start = source.indexOf("func provider(_ provider: CXProvider, perform action: CXAnswerCallAction)");
    const end = source.indexOf("func completeCallAnswer", start);
    assert.ok(start >= 0 && end > start);
    const handler = source.slice(start, end);
    assert.ok(!handler.includes("action.fulfill()"));
    assert.ok(source.includes("action.fulfill(withDateConnected: Date())"));
    assert.ok(source.includes("func provider(_ provider: CXProvider, timedOutPerforming action: CXAction)"));
  }
  for (const path of [
    "../apps/mobile/src/features/errands/customer-voice-call.ts",
    "../apps/runner/app/(app)/errand/[id]/voice-call.tsx",
  ]) {
    const source = read(path);
    assert.ok(source.includes("completeNativeVoipCallAnswer(pendingAnswer.actionId, true)"));
    assert.ok(source.includes('if (state === "connected")'));
  }
});

test("iOS ringing cancellation uses a signed native call-watch connection rather than extra VoIP pushes", () => {
  const delivery = read("../lib/notifications/voice-call-invitation-delivery.ts");
  const apns = read("../lib/notifications/apns-voip.ts");
  const token = read("../lib/notifications/voice-call-watch-token.ts");
  const route = read("../app/api/voice-call/native-watch/route.ts");
  const customerNative = read("../apps/mobile/modules/sami-voip/ios/SaMiVoipCallManager.swift");
  const runnerNative = read("../apps/runner/modules/sami-voip/ios/SaMiVoipCallManager.swift");
  assert.ok(delivery.includes("watchUrl: createVoiceCallWatchUrl(call.id)"));
  assert.ok(apns.includes("watchUrl: string"));
  assert.ok(token.includes('createHmac("sha256"'));
  assert.ok(token.includes("timingSafeEqual"));
  assert.ok(route.includes("application/x-ndjson"));
  assert.ok(route.includes("verifyVoiceCallWatchToken"));
  for (const source of [customerNative, runnerNative]) {
    assert.ok(source.includes("private func startCallWatch"));
    assert.ok(source.includes('case "rejected", "ended":'));
    assert.ok(source.includes("stopCallWatch(callId)"));
  }
  assert.ok(!read("../lib/notifications/voice-call-push.ts").includes("sendApnsVoipCallToAccount"));
});


test("CallKit answer timeouts fail the backend call through a durable native action", () => {
  for (const app of ["mobile", "runner"]) {
    const native = read(`../apps/${app}/modules/sami-voip/ios/SaMiVoipCallManager.swift`);
    const module = read(`../apps/${app}/modules/sami-voip/src/index.ts`);
    const bridgePath = app === "mobile"
      ? "../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx"
      : "../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx";
    const bridge = read(bridgePath);
    assert.match(native, /provider\(_ provider: CXProvider, timedOutPerforming action: CXAction\)/);
    assert.match(native, /enqueueAction\("answer_timeout", callId: callId\)/);
    assert.match(module, /"answer_timeout"/);
    assert.match(bridge, /action\.action === "answer_timeout"/);
    assert.match(bridge, /body: \{ action: "fail", callId: action\.callId \}/);
  }
});


test("Vercel Hobby consolidates durable recovery behind one 15-minute schedule", () => {
  const config = JSON.parse(read("../vercel.json"));
  assert.deepEqual(Object.keys(config.schedules), ["platform-recovery"]);
  assert.equal(config.schedules["platform-recovery"]?.schedule, "*/15 * * * *");
  assert.equal(
    config.schedules["platform-recovery"]?.path,
    "/api/internal/platform-recovery",
  );
  assert.equal(config.schedules["platform-recovery"]?.requestMethod, "POST");

  const recovery = read("../app/api/internal/platform-recovery/route.ts");
  for (const handler of [
    "recoverRunnerDispatch",
    "recoverRunnerIntegration",
    "recoverMessageNotifications",
    "recoverVoiceCallStates",
    "recoverVoiceCallInvitations",
  ]) {
    assert.match(recovery, new RegExp(handler));
  }
  assert.match(recovery, /for \(const task of RECOVERY_TASKS\)/);
  assert.match(recovery, /Bearer/);

  // The queue consumers remain independent fast paths; the schedule only
  // retries durable outbox work when an event-driven wake was missed.
  for (const topic of [
    "sami-runner-dispatch-wake",
    "sami-voice-call-expiry",
    "sami-voice-call-invitation",
    "sami-message-notification",
    "sami-voice-call-state",
  ]) {
    assert.match(JSON.stringify(config.functions), new RegExp(topic));
  }
});


test("CallKit timeout clears stale Answer actions and provider reset releases native resources", () => {
  const customer = read("../apps/mobile/modules/sami-voip/ios/SaMiVoipCallManager.swift");
  const runner = read("../apps/runner/modules/sami-voip/ios/SaMiVoipCallManager.swift");

  for (const source of [customer, runner]) {
    const timeoutStart = source.indexOf("func provider(_ provider: CXProvider, timedOutPerforming action: CXAction)");
    const timeoutEnd = source.indexOf("func provider(_ provider: CXProvider, perform action: CXEndCallAction)", timeoutStart);
    assert.ok(timeoutStart >= 0 && timeoutEnd > timeoutStart);
    assert.match(source.slice(timeoutStart, timeoutEnd), /acknowledgeCallAction\(entry\.key\)/);

    const resetStart = source.indexOf("func providerDidReset(_ provider: CXProvider)");
    const resetEnd = source.indexOf("func provider(_ provider: CXProvider, didActivate audioSession:", resetStart);
    assert.ok(resetStart >= 0 && resetEnd > resetStart);
    const reset = source.slice(resetStart, resetEnd);
    assert.match(reset, /stopCallWatch\(callId\)/);
    assert.match(reset, /failPendingAnswerActions\(callId: callId\)/);
    assert.match(reset, /removeCall\(callId\)/);
    assert.match(reset, /callWatchRetries\.removeAll\(\)/);
    assert.match(reset, /callKitAudioActive = false/);
  }

  assert.equal(customer, runner, "Customer and Runner native CallKit managers must remain identical.");
});


test("native call-watch URL prefers the current Vercel deployment over the production domain", () => {
  const token = read("../lib/notifications/voice-call-watch-token.ts");
  const explicit = token.indexOf("process.env.SAMI_PUBLIC_APP_URL?.trim()");
  const deployment = token.indexOf("process.env.VERCEL_URL?.trim()");
  const production = token.indexOf("process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim()");
  assert.ok(explicit >= 0 && deployment > explicit && production > deployment);
  assert.match(token, /SAMI_PUBLIC_APP_URL or a Vercel deployment URL must be available/);
});

test("Android CallStyle notification body taps open the same pending call screen", () => {
  const customerManager = read("../apps/mobile/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallNotificationManager.kt");
  const runnerManager = read("../apps/runner/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallNotificationManager.kt");
  const customerReceiver = read("../apps/mobile/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallActionReceiver.kt");
  const runnerReceiver = read("../apps/runner/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallActionReceiver.kt");
  const customerBridge = read("../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx");
  const runnerBridge = read("../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx");

  assert.equal(customerManager, runnerManager);
  assert.equal(customerReceiver, runnerReceiver);
  assert.match(customerManager, /ACTION_OPEN/);
  assert.ok(customerManager.includes("actionPendingIntent(") && customerManager.includes("ACTION_OPEN"));
  assert.ok(customerManager.includes(".setContentIntent(openCallIntent)"));
  assert.doesNotMatch(customerManager, /setFullScreenIntent|SaMiIncomingCallActivity/);
  for (const app of ["mobile", "runner"]) {
    const manifest = read(`../apps/${app}/modules/sami-voip/android/src/main/AndroidManifest.xml`);
    assert.doesNotMatch(manifest, /SaMiIncomingCallActivity/);
  }
  assert.match(customerReceiver, /ACTION_OPEN -> "open"/);
  assert.ok(customerBridge.includes('action.action === "open"'));
  assert.match(customerBridge, /acceptIncoming: "0"/);
  assert.ok(runnerBridge.includes('action.action === "open"'));
  assert.match(runnerBridge, /acceptIncoming: "0"/);
});

test("Android incoming calls use the native CallStyle channel as the only ringtone source", () => {
  for (const app of ["mobile", "runner"]) {
    const listener = read(
      `../apps/${app}/src/${app === "mobile" ? "features/errands/CustomerIncomingVoiceCallListener.tsx" : "features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx"}`,
    );
    const notification = read(
      `../apps/${app}/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallNotificationManager.kt`,
    );
    assert.doesNotMatch(listener, /InCallManager|startRingtone|stopRingtone/);
    assert.match(notification, /setSound\(ringtone, audioAttributes\)/);
    assert.match(notification, /NotificationCompat\.CallStyle\.forIncomingCall/);
  }
});

test("pending incoming call screens poll server state until accepted or ended", () => {
  const customer = read("../apps/mobile/src/features/errands/customer-voice-call.ts");
  const runner = read("../apps/runner/app/(app)/errand/[id]/voice-call.tsx");

  for (const source of [customer, runner]) {
    assert.match(source, /const waitingForAnswer =/);
    assert.ok(source.includes('(waitingForAnswer ? activeIncomingCallId : "")'));
    assert.match(
      source,
      /pollTimer = setInterval\(\(\) => \{\s*void pollCallState\(\);\s*\}, 2000\)/,
    );
    assert.match(source, /if \(waitingForAnswer\) \{[\s\S]*?This call was answered on another device/);
    assert.match(source, /This incoming call is no longer available/);
  }
});


test("Android incoming-call delivery verifies Expo/FCM receipts and records native receipt/post outcomes in both apps", () => {
  const push = read("../lib/notifications/expo-push.ts");
  const delivery = read("../lib/notifications/voice-call-invitation-delivery.ts");
  assert.match(push, /https:\/\/exp\.host\/--\/api\/v2\/push\/getReceipts/);
  assert.match(push, /verifyProviderReceipts/);
  assert.match(push, /Expo provider receipt verification completed/);
  assert.match(push, /did not confirm delivery to any provider/);
  assert.match(delivery, /verifyProviderReceipt: true/);
  assert.match(delivery, /sami-incoming-call-/);

  let customerService = "";
  let customerManager = "";
  for (const app of ["mobile", "runner"]) {
    const service = read(`../apps/${app}/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiFirebaseMessagingService.kt`);
    const manager = read(`../apps/${app}/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallNotificationManager.kt`);
    const module = read(`../apps/${app}/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiVoipModule.kt`);
    assert.match(service, /Received incoming-call FCM message/);
    assert.match(service, /Incoming-call notification posted by native handler/);
    assert.match(service, /FCM message was received but native notification was not posted/);
    assert.match(manager, /NotificationManagerCompat\.from\(appContext\)\.areNotificationsEnabled\(\)/);
    assert.match(manager, /IMPORTANCE_NONE/);
    assert.match(manager, /Posted incoming CallStyle notification/);
    assert.match(module, /SaMiCallNotificationManager\.showIncomingCall\(context, payload\)/);
    if (app === "mobile") {
      customerService = service;
      customerManager = manager;
    } else {
      assert.equal(service, customerService, "Customer and Runner FCM services must remain identical.");
      assert.equal(manager, customerManager, "Customer and Runner notification managers must remain identical.");
    }
  }
});
