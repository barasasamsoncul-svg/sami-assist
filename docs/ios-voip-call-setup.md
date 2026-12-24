# SaMi iOS PushKit and CallKit setup

This guide configures native incoming-call delivery for both SaMi iOS apps. The native integration is in apps/mobile/modules/sami-voip and apps/runner/modules/sami-voip. Do not upload Apple credentials to GitHub or paste the private key into chat.

## 1. Apple Developer identifiers

In Apple Developer → Certificates, Identifiers & Profiles → Identifiers, open both explicit App IDs:

- com.sami.errands — SaMi Customer
- com.sami.runner — SaMi Runner

Enable the Push Notifications capability for each identifier and save the changes. Refresh the iOS distribution profiles after the capability change. PushKit uses a separate VoIP push token; the regular Push Notifications capability remains required for ordinary notifications.

## 2. Create one APNs authentication key

In Apple Developer → Certificates, Identifiers & Profiles → Keys:

1. Create a key named SaMi VoIP APNs.
2. Enable Apple Push Notifications service (APNs).
3. Register the key and download its .p8 file. Apple only makes the private key downloadable once.
4. Record the Key ID shown for the key.
5. Record the Team ID from Apple Developer → Membership Details.

The same APNs authentication key can send VoIP pushes for both SaMi bundle identifiers. Keep the .p8 file in a secure password manager; never commit it to the repository.

## 3. Add the APNs secrets to Vercel

Open the SaMi Assist project in Vercel → Settings → Environment Variables. Add these exact names:

| Variable | Value |
|---|---|
| APNS_VOIP_KEY_ID | The APNs key's Key ID |
| APNS_VOIP_TEAM_ID | The Apple Developer Team ID |
| APNS_VOIP_PRIVATE_KEY | The complete contents of the downloaded .p8 file |

A read-only check of the connected SaMi Vercel project found that these three APNs variables are not configured yet. Add them now. Set them for Production, and also Preview when testing against a Vercel Preview deployment. Store all three as sensitive/secret values. Paste the .p8 contents with the BEGIN PRIVATE KEY and END PRIVATE KEY lines included. Vercel can store multiline values; the server also normalizes escaped newline sequences.

The APNs sender creates the ES256 provider JWT at runtime, caches it for less than one hour, and sends to Apple's production or sandbox APNs endpoint according to each registered device's environment.

## 4. EAS build environments

The EAS profiles now set SAMI_APNS_ENVIRONMENT:

- development and preview profiles use sandbox.
- production profiles use production.

The withSamiVoip config plugin adds the iOS voip and audio background modes, writes the matching APNs environment into the built app's Info.plist, and sets the aps-environment entitlement to development for sandbox builds or production for production builds. The native PushKit module uses the Info.plist value when registering the device token with SaMi.

After enabling Push Notifications for both App IDs, open a terminal in each app and refresh EAS iOS credentials/provisioning profiles. Run these commands from the repository root:

Customer: from apps/mobile, run npx eas-cli@latest credentials --platform ios and then npx eas-cli@latest build --platform ios --profile production.

Runner: from apps/runner, run npx eas-cli@latest credentials --platform ios and then npx eas-cli@latest build --platform ios --profile production.

Use the development profile for a sandbox development client. A new native iOS build is required for both apps: an OTA JavaScript update cannot add the PushKit delegate, CallKit provider, or background modes.

## 5. Database and deployment

The 2026-12-24-sami-ios-voip-devices.sql migration creates public.voip_push_devices in the Customer database. The existing database migration workflow applies it after PR #281 is merged and deployed. The /api/notifications/voip-devices endpoint registers and deactivates tokens under the authenticated Customer or Runner account. Logout also sends the token to the authenticated server logout path as a cleanup fallback.

The incoming-call APIs send Android invitations through the existing Expo data-only path and iOS invitations through APNs VoIP, using the matching <bundle-id>.voip topic. Missed-call alerts use ordinary visible Expo notifications; PushKit is reserved for incoming call invitations.

## 6. Physical-device acceptance

After Vercel secrets, the database migration, and both iOS builds are in place, test with two physical iPhones:

1. Sign in to Customer and Runner on separate devices and confirm each device registers a VoIP token in public.voip_push_devices with the correct bundle ID and environment.
2. Test Customer → Runner and Runner → Customer while the recipient app is foregrounded, backgrounded, locked, and terminated (not force-quit).
3. Answer from the native CallKit screen and verify the existing WebRTC call screen starts and two-way audio works.
4. Decline from CallKit and verify the server records rejected, not missed.
5. End an answered call from the CallKit UI and verify both participants leave the call.
6. Cancel an unanswered invitation from the caller and verify the recipient's CallKit screen closes.
7. Let an invitation ring unanswered and verify it ends at the 45-second deadline and the caller receives a visible Missed call notification that opens the conversation.
8. Sign out from both apps and confirm the corresponding row in public.voip_push_devices becomes inactive.

The code and Expo prebuild checks do not replace the physical-device tests above. Keep PR #281 in draft until those tests pass.