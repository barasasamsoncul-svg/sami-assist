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
