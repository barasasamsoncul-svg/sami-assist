# SaMi Customer ↔ Runner call and notification acceptance

Branch: `fix/voice-call-notification-lifecycle-2026-12-24`

This checklist distinguishes implementation changes from runtime verification. A checked implementation item does not mean it has passed on a physical device.

## Communication access policy

Customer ↔ Runner messages and calls exist only while the Customer errand is `assigned`, `accepted`, or `in_progress`, and the Runner job is `accepted` or `in_progress`. `requested`, Runner `completed`, Customer `completion_submitted` / `completed`, `cancelled`, `disputed`, and any other terminal or unassigned state do not provide messaging or calling access.

The Runner's `submit_completion` action marks the Runner job `completed`. In the same Runner database transaction, any ringing or active voice call for that job is marked ended. After commit, both participants receive the normal call-cancellation event. This closes communication immediately, even while the Customer's separate completion confirmation screen remains open. Confirmation or dispute continues through the dedicated completion flow; it does not reopen chat or calling. Completed conversation history is not a read-only feature and must not be reachable from global Messages, notification inboxes, push taps, or old deep links. Other lifecycle closures remain enforced by the authenticated message/call APIs and the call polling cleanup path.

## Implemented in this branch

- [x] The active-errand policy is enforced on both Customer and Runner message APIs and voice-call APIs. Customer errand must be `assigned`, `accepted`, or `in_progress`; Runner job must be `accepted` or `in_progress`. Runner `submit_completion` immediately closes communication, before Customer confirmation.
- [x] Customer and Runner message inbox APIs hide message notifications unless both lifecycle records remain active. The legacy Customer Messages page also filters completed errands.
- [x] Push taps for old message / missed-call alerts revalidate active message access before navigation; completed conversations are dismissed instead of opened.
- [x] Customer home unread notification count is connected to the real filtered inbox count, and Runner dashboard Quick Access links to the Runner notification inbox.
- [x] Both call-start APIs insert per-platform delivery records and enqueue an idempotent Vercel Queue invitation before committing the ringing call. Queue delivery tracks Android Expo and iOS PushKit separately as delivered, unavailable, failed or cancelled.
- [x] Strict incoming invitation delivery propagates Expo ticket, APNs response and missing-device errors to the durable queue retry path instead of silently swallowing them.
- [x] Answered calls use a distinct `incoming_voice_call_answered` event. Both apps dismiss only the incoming alert and mark CallKit connected; they do not report the active call as remotely ended.
- [x] Runner `submit_completion` marks the job completed and atomically ends any ringing/active call in the same Runner database transaction; after commit, both participants receive cancellation notifications.
- [x] Android notification Decline is persisted in SecureStore before dismissal and retried through the authenticated API on app launch/resume until confirmed or the call is terminal.
- [x] Customer and Runner chat submissions include client message IDs. The Runner database unique key makes retried sends return the original message and retry the cross-database inbox insert rather than duplicating the chat message.
- [x] Added Runner migration `2026-12-24-runner-communication-reliability.sql` for the message idempotency key and per-platform call invitation delivery table.
- [x] Runner Mapbox podspec declaration now matches its SaMiMapbox podspec filename so Runner CocoaPods can proceed to the SaMiVoip pod.

- [x] Customer → Runner messages are written to `public.runner_notifications` and addressed to the receiving `job.runner_id`.
- [x] Runner → Customer messages are written to `public.notifications` and addressed to the errand's resolved `customerId`.
- [x] Both app notification handlers allow the visible `voice_call_missed` event through; the Expo-compatible payload includes `localCallAlert: "true"`.
- [x] Both iOS `sami-voip` local modules include `ios/SaMiVoip.podspec`, and each app explicitly configures Expo Autolinking's `nativeModulesDir` as `./modules`.
- [x] Native CallKit actions have durable IDs and remain in `UserDefaults` until JavaScript explicitly acknowledges them. Reject / End API failures retain the action and retry while the app is foregrounded; the queue is drained again on app resume.
- [x] CallKit `audio_activated`, `audio_deactivated`, and provider reset events are handled by both bridges. The WebRTC screens avoid starting a competing iOS audio session while CallKit owns the active audio session.
- [x] Customer Expo push tokens are persisted in SecureStore, registration is awaited before token recovery, and logout sends the token to an account-scoped server cleanup fallback.
- [x] Critical missed-call notification requests settle together before an expiry transaction rolls back, so a retry does not race unfinished sibling sends.
- [x] Regression contract tests cover inbox recipient routing, missed-call visibility, both iOS module manifests / action queues, and Customer token cleanup.

- [x] Incoming-call pushes are separated from ordinary message pushes.
- [x] Android data-only call pushes are converted into stable, call-specific local notifications by an early-registered Expo background task.
- [x] Android incoming-call alerts use a dedicated maximum-importance channel and are configured as sticky / non-auto-dismissable while ringing.
- [x] Answer and Decline notification actions are registered in both apps.
- [x] The incoming alert is dismissed by call ID when answered, declined, ended, rejected, missed, or failed.
- [x] A cancellation event is sent to both participants; foreground listeners clear the incoming-call state and stop the in-app ringtone.
- [x] Every Customer-initiated and Runner-initiated call persists a delayed Vercel Queue expiry message with a 45-second delay and a call-specific idempotency key before the ringing transaction commits.
- [x] The queue consumer expires only a call that is still `ringing`, and transactionally sends both participant alert-clear events plus the caller's visible `Missed call` notification.
- [x] Critical missed-call push failures and malformed / rejected Expo tickets propagate to the queue; the database transition rolls back so the message can be retried. Ordinary notifications retain best-effort delivery behavior.
- [x] A 45-second Next.js `after()` timer remains as a fast, best-effort fallback and invokes the same transactional expiry routine as the durable queue.
- [x] Participant GET cleanup no longer pre-empts ringing-call expiry; it only expires active calls with a stale 3-minute heartbeat.
- [x] Runner call-start cleanup uses `RETURNING *` so any old calls it releases can be notified.
- [x] Stale active calls are expired after 3 minutes without a heartbeat when a participant polls or starts another call.
- [x] The original caller receives a distinct `Missed call` notification when the call expires unanswered.
- [x] Call rejection and call expiry remain distinct states; a rejected call is not recorded as missed.
- [x] Message pushes use the title `New message` and include the sender name with the preview, not the generic `Message from …` phrase.
- [x] Incoming-call copy uses the caller name and `Incoming voice call`.
- [x] Both apps package a dedicated `incallmanager_ringback.mp3` resource for the existing `_BUNDLE_` outgoing ringback configuration.
- [x] Customer dependency and lockfile include `expo-task-manager`.
- [x] Runner Expo push token is persisted in SecureStore after successful registration so logout can recover it after an app/module restart.
- [x] Runner sign-out attempts token unregistration before session cleanup; the authenticated server logout route also deactivates the supplied token as a fallback, scoped to the exact Runner account and session.
- [x] Runner push-token cleanup retains the locally saved token when server confirmation fails so a later authenticated sign-out can retry.
- [x] Customer and Runner chat messages are inserted into the receiving participant's correct in-app notification inbox with message-ID deduplication.
- [x] Customer and Runner have separate native Expo modules that register PushKit VoIP tokens through an early Expo AppDelegate subscriber.
- [x] Incoming iOS VoIP pushes are reported to CallKit natively before JavaScript runs; call identifiers and route context are persisted for cold-start Answer actions.
- [x] CallKit Answer / Reject / End actions are bridged to the existing Customer and Runner WebRTC call APIs.
- [x] Server-side APNs VoIP delivery uses separate per-device VoIP tokens, the .voip bundle topic, APNs provider JWT authentication, and the correct sandbox/production endpoint.
- [x] iOS apps receive voip and audio background modes through the native config plugin; EAS profiles select sandbox or production APNs environment.
- [x] The iOS config plugin also sets the matching aps-environment entitlement (`development` for sandbox builds and `production` for production builds).
- [x] Customer and Runner logout paths attempt PushKit token deactivation, with authenticated server-side logout fallbacks.
- [x] Missed-call events are sent as visible notifications rather than best-effort silent pushes.

## Runtime acceptance tests — pending physical-device verification

- [ ] Customer calls Runner while Runner is foregrounded: one incoming-call alert is shown and the Runner hears the incoming ringtone.
- [ ] Customer calls Runner while Runner is backgrounded: the alert remains in the notification shade and cannot be swiped away while ringing.
- [ ] Customer calls Runner while Runner app process is terminated (not force-stopped): the alert is delivered and shown.
- [ ] Runner calls Customer in the same three app states.
- [ ] Decline from the notification removes the alert immediately on the declining device and on the caller's device; both incoming ringtones stop.
- [ ] Answer from the notification removes the ringing alert and the caller hears ringback only until the call connects.
- [ ] Connected call audio replaces ringback; no ringtone or ringback continues over the conversation.
- [ ] Marking an errand completed during an active call ends the call on both devices and clears CallKit / Android ringing UI.
- [ ] Completed errands disappear from both inboxes and global Messages; old message and missed-call notifications cannot reopen their conversation.
- [ ] Ending a connected call removes the call notification and stops call audio on both devices.
- [ ] An unanswered call expires and the caller sees `Missed call`; the recipient's incoming alert is removed.
- [ ] A declined call is shown as declined / rejected, not missed.
- [ ] A missed-call notification opens the related Customer ↔ Runner conversation when tapped.
- [ ] Customer-to-Runner message notifications show `New message`, sender, and message preview.
- [ ] Runner-to-Customer message notifications show the same professional format.
- [x] On application-code head `21498d4f1d81cf37f0e9d7c0adf2bbbe41359528`, shared Next.js production build and all 47 regression tests passed (GitHub Actions run `51639680349`).
- [x] Customer Android export, TypeScript check, and native prebuild passed on the same head (run `51639680349`).
- [x] Runner Android export, TypeScript check, and native prebuild passed on the same head (run `51639680349`).
- [ ] Customer and Runner macOS CocoaPods autolinking checks remain queued in run `51639680349`; current-head `SaMiVoip` linkage is not yet verified.
- [ ] Vercel Preview deployment and live queue / TURN runtime verification have not been confirmed for the current PR head.
- [ ] The new Runner migration must be applied before releasing the updated call/message APIs. `.github/workflows/sami-production-migrations.yml` applies Runner migrations on a Vercel production deployment of `main`; it has not run for this draft PR.
- [ ] Verify Customer and Runner iOS sign-out deactivate their VoIP device tokens in the Customer database, then sign in again and confirm re-registration.
- [ ] Enable Push Notifications capability for both bundle identifiers, configure the APNs .p8 secrets in Vercel, and refresh EAS provisioning profiles.
- [ ] Add APNS_VOIP_KEY_ID, APNS_VOIP_TEAM_ID, and APNS_VOIP_PRIVATE_KEY to the Vercel project. A read-only environment-name check found none of these keys configured yet.
- [ ] Build both Customer and Runner iOS apps with the native PushKit / CallKit modules.
- [ ] Customer calls Runner on iOS while the recipient app is foregrounded, backgrounded, locked, and terminated (not force-quit); CallKit presents one incoming call each time.
- [ ] Runner calls Customer on iOS in the same app states; CallKit presents one incoming call each time.
- [ ] Answer from CallKit opens the corresponding WebRTC screen and establishes two-way audio.
- [ ] Decline from CallKit records rejected; an unanswered call becomes missed after 45 seconds.
- [ ] End from CallKit terminates the server call and closes the call UI on both devices.
- [ ] Remote cancellation closes the recipient's CallKit screen and stops ringing.
- [ ] A missed-call notification is visible and tapping it opens the correct Customer ↔ Runner conversation.
- [ ] Verify the delayed queue delivery, missed-call notification, and retry behavior on a deployed Vercel Preview, including a caller/recipient pair with both apps closed.
- [ ] Confirm the Cloudflare TURN key ID and API token values are valid in Production, Preview, and Development by requesting ICE servers from each deployed environment; Vercel secret values are not readable through this audit.
- [ ] After the production migration workflow runs, verify `runner_job_messages_client_request_unique` and `runner_job_voice_call_deliveries` exist in the Runner database before enabling the new APIs.

## Platform scope and remaining verification

See [iOS VoIP setup](./ios-voip-call-setup.md) for the Apple Developer, Vercel, EAS, and device-test procedure.

- Android uses a sticky, high-priority notification with registered Answer / Decline actions. This patch does not yet integrate Android Telecom CallStyle.
- iOS now has native PushKit token registration and a CallKit provider in both Customer and Runner local Expo modules. Incoming VoIP pushes are reported to CallKit before JavaScript navigation, and native Answer / Reject / End actions are bridged to the existing WebRTC screens.
- The server stores separate VoIP tokens, signs APNs provider JWTs from Vercel secrets, and sends VoIP pushes to the matching bundle-id.voip topic. Android incoming calls continue to use Expo push.
- The native module adds a 45-second local CallKit timeout for unanswered calls. The server's expiry updates the call to missed; the caller receives a visible Missed call notification. Remote cancellation and terminal WebRTC state changes close the native CallKit UI.
- Apple Push Notifications capability and APNs authentication are account configuration requirements. Follow docs/ios-voip-call-setup.md to configure both App IDs, the APNs .p8 key and Vercel secrets, then refresh EAS iOS credentials and build both apps.
- Apple requires VoIP pushes received through PushKit to be reported to CallKit on iOS 13 and later. This branch implements that native report path; physical-device verification remains required. See Apple's [PushKit guidance](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit) and [CallKit incoming-call guidance](https://developer.apple.com/documentation/callkit/making-and-receiving-voip-calls).
- Expo native configuration changed in both apps. Fresh Customer and Runner native builds are required; an OTA JavaScript update cannot add the ringback resource or background notification native configuration.
- Physical-device audio routing, lock-screen presentation, Android OEM variations, and the complete end-to-end lifecycle remain unchecked until the device tests above are run. The primary 45-second expiry mechanism is a delayed Vercel Queue message with a 24-hour retention window and retry on callback / push-delivery failure. The Next.js `after()` timer remains only as a fast fallback; the Customer and Runner API routes allow 90 seconds for that callback. The queue consumer is registered as a private Vercel Queue trigger in `vercel.json`.


## Additional iOS lifecycle hardening

- [x] Use the iOS 26 metadata-aware PushKit delegate and honor `PKVoIPPushMetadata.mustReport`; retain the legacy callback as a mandatory-report compatibility path.
- [x] Retain the native `CXAnswerCallAction` until WebRTC reports a connected peer; fail it and report a failed CallKit call if connection setup fails or the action times out.
- [x] Include a short-lived HMAC-signed watch URL in the initial VoIP invitation. Native iOS holds an HTTPS NDJSON stream while CallKit is ringing and reports remote-ended, rejected, missed, failed, or active state without sending subsequent PushKit notifications.
- [ ] Verify the native HTTPS stream remains active under real iOS background suspension and that CallKit dismisses immediately on remote hang-up.
- [ ] Verify CallKit Answer completion follows the actual two-way WebRTC audio connection on supported iOS versions.


The native call-watch URL uses `SAMI_PUBLIC_APP_URL` when explicitly configured; otherwise it uses the current deployment's `VERCEL_URL` before the project production URL so Preview calls are watched against the same deployment/database.
