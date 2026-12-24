# SaMi Customer ↔ Runner call and notification acceptance

Branch: `fix/voice-call-notification-lifecycle-2026-12-24`

This checklist distinguishes implementation changes from runtime verification. A checked implementation item does not mean it has passed on a physical device.

## Implemented in this branch

- [x] Incoming-call pushes are separated from ordinary message pushes.
- [x] Android data-only call pushes are converted into stable, call-specific local notifications by an early-registered Expo background task.
- [x] Android incoming-call alerts use a dedicated maximum-importance channel and are configured as sticky / non-auto-dismissable while ringing.
- [x] Answer and Decline notification actions are registered in both apps.
- [x] The incoming alert is dismissed by call ID when answered, declined, ended, rejected, missed, or failed.
- [x] A cancellation event is sent to both participants; foreground listeners clear the incoming-call state and stop the in-app ringtone.
- [x] A server-side post-response expiry check marks an unanswered call as missed after 45 seconds, even if neither app is polling; participant polling also provides an idempotent recovery path.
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
- [x] Customer and Runner chat messages are inserted into their respective in-app notification inboxes with message-ID deduplication.

## Runtime acceptance tests — pending physical-device verification

- [ ] Customer calls Runner while Runner is foregrounded: one incoming-call alert is shown and the Runner hears the incoming ringtone.
- [ ] Customer calls Runner while Runner is backgrounded: the alert remains in the notification shade and cannot be swiped away while ringing.
- [ ] Customer calls Runner while Runner app process is terminated (not force-stopped): the alert is delivered and shown.
- [ ] Runner calls Customer in the same three app states.
- [ ] Decline from the notification removes the alert immediately on the declining device and on the caller's device; both incoming ringtones stop.
- [ ] Answer from the notification removes the ringing alert and the caller hears ringback only until the call connects.
- [ ] Connected call audio replaces ringback; no ringtone or ringback continues over the conversation.
- [ ] Ending a connected call removes the call notification and stops call audio on both devices.
- [ ] An unanswered call expires and the caller sees `Missed call`; the recipient's incoming alert is removed.
- [ ] A declined call is shown as declined / rejected, not missed.
- [ ] A missed-call notification opens the related Customer ↔ Runner conversation when tapped.
- [ ] Customer-to-Runner message notifications show `New message`, sender, and message preview.
- [ ] Runner-to-Customer message notifications show the same professional format.
- [x] Customer and Runner Android exports and TypeScript checks pass (GitHub Actions run 51608565272).
- [x] Customer and Runner native prebuilds pass and verify the packaged Android/iOS ringback resource (GitHub Actions run 51608565272).
- [x] Shared Next.js build and tests pass, including Runner logout API changes (GitHub Actions run 51608565272).
- [x] Vercel preview deployment check passes for this branch.
- [ ] Verify Runner sign-out deactivates the device token in the Customer database, then sign in again and confirm the token is registered for the active Runner account.
- [ ] Verify a 45-second missed-call expiry callback on a deployed Vercel preview, including a caller/recipient pair with both apps closed.

## Platform scope and remaining verification

- Android uses a sticky, high-priority notification with registered Answer / Decline actions. This patch does not yet integrate Android Telecom `CallStyle`.
- iOS currently receives categorized ordinary notification alerts and data-only cancellation / missed-call events only. Full native PushKit VoIP-token registration, APNs VoIP delivery, and CallKit incoming-call reporting are not implemented; do not treat iOS incoming-call handling as production-complete.
- Apple requires VoIP pushes received through PushKit to be reported to CallKit on iOS 13 and later. A proper implementation needs a separate PushKit token for each app/device, a server-side APNs VoIP sender and credentials, native CallKit answer/end bridging to the existing WebRTC call state, the required iOS capabilities, and physical-device verification. See Apple's [PushKit guidance](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit) and [CallKit incoming-call guidance](https://developer.apple.com/documentation/callkit/making-and-receiving-voip-calls).
- Expo native configuration changed in both apps. Fresh Customer and Runner native builds are required; an OTA JavaScript update cannot add the ringback resource or background notification native configuration.
- Physical-device audio routing, lock-screen presentation, Android OEM variations, and the complete end-to-end lifecycle remain unchecked until the device tests above are run. The delayed expiry callback uses Next.js `after()` and the voice-call routes allow 90 seconds for the background callback; it does not add another recurring Vercel Schedule.
