import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

for (const app of ["mobile", "runner"]) {
  const root = "../apps/" + app;
  test(app + " registers the native Android SaMi VoIP module", () => {
    const config = JSON.parse(read(root + "/modules/sami-voip/expo-module.config.json"));
    const packageJson = JSON.parse(read(root + "/package.json"));
    const buildFromSource = packageJson.expo?.autolinking?.android?.buildFromSource ?? [];
    assert.ok(
      buildFromSource.includes("expo-notifications"),
      "expo-notifications must build from source because sami-voip extends its ExpoFirebaseMessagingService",
    );
    assert.ok(config.platforms.includes("android"));
    assert.ok(config.android.modules.includes("expo.modules.samivoip.SaMiVoipModule"));

    const gradle = read(root + "/modules/sami-voip/android/build.gradle");
    assert.match(gradle, /project\(":expo-notifications"\)/);
    assert.match(gradle, /firebase-messaging:25\.0\.1/);
    assert.ok(!gradle.includes("consumerProguardFiles"));
  });

  test(app + " native Android call notification uses CallStyle and rings without React Native", () => {
    const manager = read(root + "/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiCallNotificationManager.kt");
    const service = read(root + "/modules/sami-voip/android/src/main/java/expo/modules/samivoip/SaMiFirebaseMessagingService.kt");
    const manifest = read(root + "/modules/sami-voip/android/src/main/AndroidManifest.xml");
    assert.match(manager, /NotificationCompat\.CallStyle\.forIncomingCall/);
    assert.match(manager, /NotificationCompat\.CATEGORY_CALL/);
    assert.match(manager, /Notification\.FLAG_INSISTENT/);
    assert.match(manager, /Notification\.FLAG_ONGOING_EVENT/);
    assert.match(manager, /setContentIntent\(openCallIntent\)/);
    assert.match(manager, /ACTION_OPEN/);
    assert.doesNotMatch(manager, /setFullScreenIntent|SaMiIncomingCallActivity/);
    assert.match(manager, /NotificationManager\.IMPORTANCE_HIGH/);
    assert.match(manager, /RingtoneManager\.TYPE_RINGTONE/);
    assert.match(manager, /setTimeoutAfter\(RING_TIMEOUT_MS\)/);
    assert.match(manager, /PENDING_ACTIONS_KEY/);
    assert.match(manager, /fun persistAction/);
    assert.match(service, /: ExpoFirebaseMessagingService\(\)/);
    assert.match(service, /"incoming_voice_call"/);
    assert.match(service, /showIncomingCall\(applicationContext, data\)/);
    assert.match(service, /super\.onMessageReceived\(remoteMessage\)/);
    assert.match(manifest, /SaMiFirebaseMessagingService/);
    assert.match(manifest, /SaMiCallActionReceiver/);
    assert.doesNotMatch(manifest, /SaMiIncomingCallActivity/);
  });

  test(app + " Android manifest grants call presentation permissions and replaces Expo FCM service", () => {
    const plugin = read(root + "/plugins/withSamiVoip.js");
    assert.match(plugin, /withAndroidManifest/);
    assert.match(plugin, /android\.permission\.USE_FULL_SCREEN_INTENT/);
    assert.match(plugin, /android\.permission\.VIBRATE/);
    assert.match(plugin, /ExpoFirebaseMessagingService/);
    assert.match(plugin, /tools:node/);
  });

  test(app + " Android background FCM alert delegates to native CallStyle", () => {
    const task = read(app === "mobile"
      ? "../apps/mobile/src/features/notifications/CustomerCallNotificationTask.ts"
      : "../apps/runner/src/features/notifications/RunnerCallNotificationTask.ts");
    const module = read(root + "/modules/sami-voip/src/index.ts");
    const bridge = read(app === "mobile"
      ? "../apps/mobile/src/features/notifications/CustomerVoipCallBridge.tsx"
      : "../apps/runner/src/features/notifications/RunnerVoipCallBridge.tsx");
    const screen = read(app === "mobile"
      ? "../apps/mobile/src/features/errands/customer-voice-call.ts"
      : "../apps/runner/app/(app)/errand/[id]/voice-call.tsx");
    assert.match(task, /if \(Platform\.OS === "android"\)[\s\S]{0,380}showNativeIncomingCall\(payload\);[\s\S]{0,100}return;/);
    assert.match(task, /dismissNativeIncomingCall\(callId\)/);
    assert.match(module, /Platform\.OS === "ios" \|\| Platform\.OS === "android"/);
    assert.match(module, /native\.showIncomingCall\(payload\)/);
    assert.match(bridge, /if \(Platform\.OS === "android"\)[\s\S]{0,380}processActions\(\)/);
    assert.match(bridge, /setInterval\(\(\) => void processActions\(\), 1200\)/);
    assert.match(screen, /Platform\.OS === "ios" \|\| Platform\.OS === "android"/);
    assert.match(screen, /completeNativeVoipCallAnswer\(pendingAnswer\.actionId, true\)/);
  });
}

test("incoming Android call push is high-priority data-only so native FCM can ring in background", () => {
  const invitation = read("../lib/notifications/voice-call-invitation-delivery.ts");
  const push = read("../lib/notifications/expo-push.ts");
  assert.match(invitation, /androidDataOnly: true/);
  assert.match(invitation, /platform: "android"/);
  assert.match(push, /priority: "high"/);
  assert.match(push, /data: input\.data/);
  assert.match(push, /dataOnly === true/);
});

test("Runner messages compare sender_ref as text while retaining UUID ownership checks", () => {
  const source = read("../app/api/runner/jobs/[id]/messages/route.ts");
  assert.match(source, /accepted_runner_id = \$2::uuid/);
  assert.match(source, /'runner', \$2::text/);
  assert.match(source, /m\.sender_ref = \$2::text/);
});

test("message notification queue accepts canonical five-part RFC UUIDs", () => {
  const source = read("../app/api/queues/message-notification/route.ts");
  assert.match(source, /\^\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[1-8\]\[0-9a-f\]\{3\}-\[89ab\]\[0-9a-f\]\{3\}-\[0-9a-f\]\{12\}\$/);
});

test("Runner iOS Mapbox pre-install hook selects the exact podspec name", () => {
  const plugin = read("../apps/runner/plugins/withSamiMapboxNative.js");
  const podspec = read("../apps/runner/modules/sami-mapbox/ios/SaMiMapbox.podspec");
  assert.match(podspec, /s\.name\s*=\s*'SaMiMapbox'/);
  assert.match(plugin, /pod_target\.name\s*==\s*'SaMiMapbox'/);
  assert.doesNotMatch(plugin, /pod_target\.name\s*==\s*'sami-mapbox'/);
});

test("Customer validation does not build an APK; the production release workflow builds it", () => {
  const checks = read("../.github/workflows/sami-runner-check.yml");
  const customerJob = checks.split("  runner-mobile:")[0];
  const releases = read("../.github/workflows/sami-native-check.yml");
  assert.doesNotMatch(customerJob, /assembleDebug|assembleRelease|Install Android SDK and NDK packages/);
  assert.match(releases, /name: Build Customer production APK/);
  assert.match(releases, /npx eas-cli@latest build/);
});
