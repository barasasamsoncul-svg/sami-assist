#!/usr/bin/env node
/**
 * SaMi Errands — scoped delivery review / dispatch / live tracking updater.
 * Run from the repository root: node /mnt/data/update-sami-delivery-flow.mjs
 * The script preflights every source edit before writing anything. Backups are
 * written outside the repository under the OS temp directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = process.cwd();
const required = [
  'apps/mobile/src/components/PickupDeliveryIntakeScreen.tsx',
  'apps/mobile/src/components/RouteSelectionScreen.tsx',
  'apps/mobile/src/features/errands/customer-lifecycle.ts',
  'apps/mobile/src/features/errands/customer-lifecycle-api.ts',
  'apps/mobile/src/features/errands/useCustomerErrandLifecycle.ts',
  'apps/mobile/app/(app)/errand/[id].tsx',
  'app/api/customer/errands/[id]/lifecycle/route.ts',
  'app/api/customer/errands/[id]/cancel/route.ts',
  'app/api/internal/runner-dispatch/route.ts',
  'apps/runner/server/automatic-dispatch.ts',
];
for (const file of required) {
  if (!fs.existsSync(path.join(ROOT, file))) {
    console.error(`Run this script from the SaMi repository root. Missing: ${file}`);
    process.exit(1);
  }
}

const original = new Map();
const updated = new Map();
const lineEndings = new Map();
const changes = [];
function load(file) {
  if (!original.has(file)) {
    const full = path.join(ROOT, file);
    const raw = fs.readFileSync(full, 'utf8');
    original.set(file, raw);
    // Match source independently of Windows CRLF vs Unix LF, while retaining
    // each existing file's original newline convention when writing it back.
    lineEndings.set(file, raw.includes('\r\n') ? '\r\n' : '\n');
    updated.set(file, raw.replace(/\r\n/g, '\n'));
  }
  return updated.get(file);
}
function replaceOnce(file, from, to, label) {
  const source = load(file);
  const count = source.split(from).length - 1;
  if (count !== 1) {
    throw new Error(`${label}: expected one exact source match in ${file}, found ${count}. No files have been written.`);
  }
  updated.set(file, source.replace(from, to));
  changes.push(`${file}: ${label}`);
}
function ensureNamedImport(file, moduleName, namedImport, label) {
  const source = load(file);
  const escapedModule = moduleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importPattern = new RegExp(
    `import\\s*\\{([\\s\\S]*?)\\}\\s*from\\s*["']${escapedModule}["']\\s*;?`,
  );
  const match = source.match(importPattern);
  if (!match) {
    throw new Error(`${label}: could not find a named import from ${moduleName} in ${file}. No files have been written.`);
  }

  const specifiers = match[1]
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (specifiers.some((item) => item === namedImport || item.startsWith(`${namedImport} as `))) {
    changes.push(`${file}: ${label} (already present)`);
    return;
  }

  specifiers.push(namedImport);
  const replacement = `import {\n${specifiers.map((item) => `  ${item},`).join("\n")}\n} from "${moduleName}";`;
  updated.set(file, source.replace(match[0], replacement));
  changes.push(`${file}: ${label}`);
}
function addFile(file, content, label) {
  const full = path.join(ROOT, file);
  if (fs.existsSync(full)) throw new Error(`${label}: ${file} already exists. No files have been written.`);
  updated.set(file, content);
  changes.push(`${file}: ${label}`);
}
function writeAll() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRoot = path.join(os.tmpdir(), `sami-delivery-flow-backup-${stamp}`);
  fs.mkdirSync(backupRoot, { recursive: true });
  for (const [file, before] of original) {
    const target = path.join(backupRoot, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, before, 'utf8');
  }
  for (const [file, content] of updated) {
    const target = path.join(ROOT, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const newline = lineEndings.get(file) || '\n';
    const output = newline === '\r\n'
      ? content.replace(/\n/g, '\r\n')
      : content;
    fs.writeFileSync(target, output, 'utf8');
  }
  console.log('\nSaMi delivery-flow update applied.');
  console.log(`Backup location: ${backupRoot}`);
  console.log('\nUpdated files:');
  for (const item of changes) console.log(`  - ${item}`);
  console.log('\nNext: run the checks listed in the response.');
}

try {
  // -----------------------------------------------------------------------
  // Shared in-memory return handoff for editing route from Review Delivery.
  // -----------------------------------------------------------------------
  addFile(
    'apps/mobile/src/features/errands/pickup-delivery-route-draft.ts',
    `export type PickupDeliveryRouteUpdate = {
  pickupLat: string;
  pickupLng: string;
  pickupLabel: string;
  deliveryLat: string;
  deliveryLng: string;
  deliveryLabel: string;
  transportType: "bicycle" | "motorbike" | "vehicle";
  transportFareAmount: string;
  routeDistanceKm: string;
  routeDurationSeconds: string;
  accountMode: "personal" | "business";
  servicePaymentMethod: "cash" | "in_app";
};

let sendUpdate: PickupDeliveryRouteUpdate | null = null;
let receiveUpdate: PickupDeliveryRouteUpdate | null = null;

export function savePickupDeliveryRouteUpdate(
  mode: "send" | "receive",
  update: PickupDeliveryRouteUpdate,
): void {
  if (mode === "send") sendUpdate = update;
  else receiveUpdate = update;
}

export function takePickupDeliveryRouteUpdate(
  mode: "send" | "receive",
): PickupDeliveryRouteUpdate | null {
  const update = mode === "send" ? sendUpdate : receiveUpdate;
  if (mode === "send") sendUpdate = null;
  else receiveUpdate = null;
  return update;
}
`,
    'Add route-edit result handoff without persisting customer contact data',
  );

  // -----------------------------------------------------------------------
  // Review screen: remove package description and open route editor.
  // -----------------------------------------------------------------------
  const review = 'apps/mobile/src/components/PickupDeliveryIntakeScreen.tsx';
  replaceOnce(review,
    'import { useEffect, useMemo, useState } from "react";',
    'import { useCallback, useEffect, useMemo, useState } from "react";',
    'Import useCallback for focus refresh');
  ensureNamedImport(review, "expo-router", "useFocusEffect", "Import useFocusEffect");
  replaceOnce(review,
    'import { useSaMiTheme } from "@/theme";',
    'import { useSaMiTheme } from "@/theme";\nimport {\n  takePickupDeliveryRouteUpdate,\n  type PickupDeliveryRouteUpdate,\n} from "@/features/errands/pickup-delivery-route-draft";',
    'Import route return handoff');
  replaceOnce(review,
    '  const pickupLabel = routeParams.pickupLabel || "";\n  const deliveryLabel = routeParams.deliveryLabel || "";\n\n  const pickupLatitude = Number(routeParams.pickupLat);\n  const pickupLongitude = Number(routeParams.pickupLng);\n\n  const deliveryLatitude = Number(routeParams.deliveryLat);\n  const deliveryLongitude = Number(routeParams.deliveryLng);',
    '  const [routeOverride, setRouteOverride] =\n    useState<PickupDeliveryRouteUpdate | null>(null);\n\n  useFocusEffect(\n    useCallback(() => {\n      const updatedRoute = takePickupDeliveryRouteUpdate(mode);\n      if (updatedRoute) setRouteOverride(updatedRoute);\n    }, [mode]),\n  );\n\n  const pickupLabel = routeOverride?.pickupLabel ?? routeParams.pickupLabel ?? "";\n  const deliveryLabel = routeOverride?.deliveryLabel ?? routeParams.deliveryLabel ?? "";\n\n  const pickupLatitude = Number(routeOverride?.pickupLat ?? routeParams.pickupLat);\n  const pickupLongitude = Number(routeOverride?.pickupLng ?? routeParams.pickupLng);\n\n  const deliveryLatitude = Number(routeOverride?.deliveryLat ?? routeParams.deliveryLat);\n  const deliveryLongitude = Number(routeOverride?.deliveryLng ?? routeParams.deliveryLng);',
    'Keep updated locations in Review when Route Selection returns');
  replaceOnce(review,
    '  const transportType: TransportType | null =\n    routeParams.transportType === "bicycle" ||\n    routeParams.transportType === "motorbike" ||\n    routeParams.transportType === "vehicle"\n      ? routeParams.transportType\n      : null;',
    '  const rawTransportType = routeOverride?.transportType ?? routeParams.transportType;\n  const transportType: TransportType | null =\n    rawTransportType === "bicycle" ||\n    rawTransportType === "motorbike" ||\n    rawTransportType === "vehicle"\n      ? rawTransportType\n      : null;',
    'Use edited transport selection');
  replaceOnce(review,
    '  const routeDistance = Number(routeParams.routeDistanceKm);\n  const routeDurationSeconds = Number(\n    routeParams.routeDurationSeconds,\n  );',
    '  const routeDistance = Number(routeOverride?.routeDistanceKm ?? routeParams.routeDistanceKm);\n  const routeDurationSeconds = Number(\n    routeOverride?.routeDurationSeconds ?? routeParams.routeDurationSeconds,\n  );',
    'Use edited route distance and duration');
  replaceOnce(review,
    '  const transportEstimate =\n    routeParams.transportFareAmount &&\n    Number.isFinite(Number(routeParams.transportFareAmount))\n      ? Number(routeParams.transportFareAmount)\n      : null;',
    '  const rawTransportFare = routeOverride?.transportFareAmount ?? routeParams.transportFareAmount;\n  const transportEstimate =\n    rawTransportFare &&\n    Number.isFinite(Number(rawTransportFare))\n      ? Number(rawTransportFare)\n      : null;',
    'Use edited transport quote');
  replaceOnce(review,
    '  const [contactName, setContactName] = useState("");\n  const [contactPhone, setContactPhone] = useState("");\n  const [itemDescription, setItemDescription] = useState("");\n  const [optionalMessage, setOptionalMessage] = useState("");',
    '  const [contactName, setContactName] = useState("");\n  const [contactPhone, setContactPhone] = useState("");\n  const [optionalMessage, setOptionalMessage] = useState("");',
    'Remove Package Description state');
  replaceOnce(review,
    '  const [accountMode, setAccountMode] =\n    useState<AccountMode>(\n      routeParams.accountMode === "business"\n        ? "business"\n        : "personal",\n    );',
    '  const [accountMode, setAccountMode] =\n    useState<AccountMode>(\n      (routeOverride?.accountMode ?? routeParams.accountMode) === "business"\n        ? "business"\n        : "personal",\n    );',
    'Initialize account mode from returned route');
  replaceOnce(review,
    '  const [paymentMethod, setPaymentMethod] =\n    useState<PaymentMethod>(\n      routeParams.servicePaymentMethod === "in_app"\n        ? "in_app"\n        : "cash",\n    );',
    '  const [paymentMethod, setPaymentMethod] =\n    useState<PaymentMethod>(\n      (routeOverride?.servicePaymentMethod ?? routeParams.servicePaymentMethod) === "in_app"\n        ? "in_app"\n        : "cash",\n    );',
    'Initialize payment method from returned route');
  replaceOnce(review,
    '  const [mpesaPhone, setMpesaPhone] = useState("");',
    '  const [mpesaPhone, setMpesaPhone] = useState("");\n\n  useEffect(() => {\n    if (!routeOverride) return;\n    setAccountMode(routeOverride.accountMode);\n    setPaymentMethod(routeOverride.servicePaymentMethod);\n  }, [routeOverride]);',
    'Refresh account and payment selections after route edit');
  replaceOnce(review,
    '    if (itemDescription.trim().length < 5) {\n      showReviewError(\n        "Describe the parcel or item you want to send or receive.",\n      );\n      return;\n    }\n\n',
    '',
    'Remove Package Description validation');
  replaceOnce(review,
    '    const item = itemDescription.trim();\n    const message = optionalMessage.trim();\n\n    const requestTitle = (\n      `${mode === "send" ? "Send" : "Receive"} delivery — ${item}`\n    ).slice(0, 160);\n\n    const descriptionParts = [\n      `Request type: ${mode === "send" ? "Send" : "Receive"}`,\n      `Account type: ${accountMode === "business" ? "Business" : "Personal"}`,\n      `${contactRole} name: ${contactName.trim()}`,\n      `${contactRole} phone: ${normalizedContactPhone}`,\n      `Item description: ${item}`,\n    ];',
    '    const message = optionalMessage.trim();\n\n    const requestTitle =\n      mode === "send" ? "Send delivery" : "Receive delivery";\n\n    const descriptionParts = [\n      `Request type: ${mode === "send" ? "Send" : "Receive"}`,\n      `Account type: ${accountMode === "business" ? "Business" : "Personal"}`,\n      `${contactRole} name: ${contactName.trim()}`,\n      `${contactRole} phone: ${normalizedContactPhone}`,\n    ];',
    'Remove package description from request payload');
  replaceOnce(review,
    '            {/* PACKAGE DESCRIPTION */}\n            <View style={common.card}>\n              <Text\n                style={{\n                  color: colors.text,\n                  fontSize: 17,\n                  fontWeight: "900",\n                }}\n              >\n                Package details\n              </Text>\n\n              <Text style={common.label}>\n                What are you {mode === "send" ? "sending" : "receiving"}?\n              </Text>\n\n              <TextInput\n                value={itemDescription}\n                onChangeText={setItemDescription}\n                placeholder="Describe the parcel or item"\n                placeholderTextColor={colors.muted}\n                multiline\n                maxLength={500}\n                textAlignVertical="top"\n                style={[\n                  common.input,\n                  {\n                    minHeight: 90,\n                    paddingTop: spacing.md,\n                  },\n                ]}\n              />\n\n              <View\n                style={{\n                  alignItems: "flex-end",\n                }}\n              >\n                <Text\n                  style={{\n                    fontSize: 11,\n                    color: colors.textMuted,\n                  }}\n                >\n                  {itemDescription.length}/500\n                </Text>\n              </View>\n            </View>\n\n',
    '',
    'Remove Package Description card');
  replaceOnce(review,
    '  function goBackToRoute() {\n    if (isSubmitting) return;\n\n    Keyboard.dismiss();\n    router.back();\n  }',
    '  function openRouteEditor() {\n    if (isSubmitting || isSubmitted) return;\n\n    Keyboard.dismiss();\n    router.push({\n      pathname: "/(app)/services/route",\n      params: {\n        mode,\n        reviewEdit: "1",\n        pickupLat: String(pickupLatitude),\n        pickupLng: String(pickupLongitude),\n        pickupLabel,\n        deliveryLat: String(deliveryLatitude),\n        deliveryLng: String(deliveryLongitude),\n        deliveryLabel,\n        transportType: transportType || "",\n        transportFareAmount: String(transportEstimate ?? ""),\n        routeDistanceKm: String(routeDistance || ""),\n        routeDurationSeconds: String(routeDurationSeconds || ""),\n        accountMode,\n        servicePaymentMethod: paymentMethod,\n      },\n    } as never);\n  }',
    'Open existing Route Selection from both review location rows');
  // Match each location card by its own section marker. The same handler is
  // also used by the header Back button, so replacing the bare onPress line
  // is ambiguous and must never be used here.
  replaceOnce(review,
    '            {/* PICKUP */}\n            <Pressable\n              accessibilityRole="button"\n              onPress={goBackToRoute}',
    '            {/* PICKUP */}\n            <Pressable\n              accessibilityRole="button"\n              onPress={openRouteEditor}',
    'Route pickup card arrow to Route Selection');
  replaceOnce(review,
    '            {/* DELIVERY */}\n            <Pressable\n              accessibilityRole="button"\n              onPress={goBackToRoute}',
    '            {/* DELIVERY */}\n            <Pressable\n              accessibilityRole="button"\n              onPress={openRouteEditor}',
    'Route delivery card arrow to Route Selection');

  // Confirmation: route to real waiting state after existing createErrand call.
  replaceOnce(review,
    '      setPaymentFeedback(feedback);\n      setPaymentNeedsAttention(needsAttention);\n      setIsSubmitted(true);\n\n      showOverlay({\n        type: needsAttention ? "warning" : "success",\n        title: needsAttention\n          ? "Delivery request created"\n          : "Delivery confirmed",\n        message:\n          `Reference: ${publicCode || errandId}\\n\\n` +\n          `SaMi service fee: ${formatKes(serverFee)}\\n\\n` +\n          feedback,\n        showState: true,\n\n        primaryAction: {\n          label: "View request",\n          onClick: () => {\n            hideOverlay();\n\n            router.replace({\n              pathname: "/(app)/errand/[id]",\n              params: { id: errandId },\n            } as never);\n          },\n        },\n\n        secondaryAction: {\n          label: "My errands",\n          onClick: () => {\n            hideOverlay();\n            router.replace("/(app)/errands" as never);\n          },\n        },\n      });',
    '      setPaymentFeedback(feedback);\n      setPaymentNeedsAttention(needsAttention);\n      setIsSubmitted(true);\n\n      hideOverlay();\n      router.replace({\n        pathname: "/(app)/errand/[id]/waiting",\n        params: {\n          id: errandId,\n          publicCode: publicCode || errandId,\n          paymentNotice: feedback,\n          paymentNeedsAttention: needsAttention ? "1" : "0",\n        },\n      } as never);',
    'After creation, show dedicated runner waiting page instead of success overlay');

  // -----------------------------------------------------------------------
  // Route Selection: seed existing Review locations and return to Review.
  // -----------------------------------------------------------------------
  const routeScreen = 'apps/mobile/src/components/RouteSelectionScreen.tsx';
  replaceOnce(routeScreen,
    'import { router, useFocusEffect } from "expo-router";',
    'import { router, useFocusEffect, useLocalSearchParams } from "expo-router";',
    'Read review-edit route parameters');
  replaceOnce(routeScreen,
    'import {\n  spacing as themeSpacing,\n  useSaMiTheme,\n} from "@/theme";',
    'import {\n  spacing as themeSpacing,\n  useSaMiTheme,\n} from "@/theme";\nimport {\n  savePickupDeliveryRouteUpdate,\n} from "@/features/errands/pickup-delivery-route-draft";',
    'Import route return handoff');
  replaceOnce(routeScreen,
    'export default function RouteSelectionScreen({\n  mode,\n}: {\n  mode: RouteMode;\n}) {\nconst {',
    'export default function RouteSelectionScreen({\n  mode,\n}: {\n  mode: RouteMode;\n}) {\n  const routeEditParams = useLocalSearchParams<{\n    reviewEdit?: string;\n    pickupLat?: string; pickupLng?: string; pickupLabel?: string;\n    deliveryLat?: string; deliveryLng?: string; deliveryLabel?: string;\n    transportType?: string; transportFareAmount?: string;\n    routeDistanceKm?: string; routeDurationSeconds?: string;\n    accountMode?: string; servicePaymentMethod?: string;\n  }>();\n  const isReviewEdit = routeEditParams.reviewEdit === "1";\n  const reviewEditApplied = useRef(false);\nconst {',
    'Read review-edit route parameters in Route Selection');
  replaceOnce(routeScreen,
    '  // GPS seeds only the customer\'s own endpoint once.\n  // Subsequent GPS updates move the blue user dot but never overwrite\n  // a manually selected place.\n  useEffect(() => {',
    '  // When editing from Review, restore both selected places before GPS seeding.\n  useEffect(() => {\n    if (!isReviewEdit || reviewEditApplied.current) return;\n    const pickupPoint = { lat: Number(routeEditParams.pickupLat), lng: Number(routeEditParams.pickupLng) };\n    const deliveryPoint = { lat: Number(routeEditParams.deliveryLat), lng: Number(routeEditParams.deliveryLng) };\n    if (!isValidPoint(pickupPoint) || !isValidPoint(deliveryPoint)) {\n      showRouteError("The saved route could not be restored. Please select both locations again.");\n      return;\n    }\n    reviewEditApplied.current = true;\n    hasSeededGps.current = true;\n    initialLocationWasGps.current = false;\n    manuallySelected.current.pickup = true;\n    manuallySelected.current.delivery = true;\n    setPickup(routePlaceFromAddress(routeEditParams.pickupLabel || "Pickup location", pickupPoint, "Pickup location", "recent"));\n    setDelivery(routePlaceFromAddress(routeEditParams.deliveryLabel || "Drop-off location", deliveryPoint, "Drop-off location", "recent"));\n    if (["bicycle", "motorbike", "vehicle"].includes(routeEditParams.transportType || "")) {\n      setSelectedTransport(routeEditParams.transportType as TransportType);\n    }\n    setAccountMode(routeEditParams.accountMode === "business" ? "business" : "personal");\n    setPaymentMethod(routeEditParams.servicePaymentMethod === "in_app" ? "in_app" : "cash");\n  }, [isReviewEdit, routeEditParams]);\n\n  // GPS seeds only the customer\'s own endpoint once.\n  // Subsequent GPS updates move the blue user dot but never overwrite\n  // a manually selected place.\n  useEffect(() => {',
    'Restore route, transport and payment selections when editing from Review');
  replaceOnce(routeScreen,
    '  try {\n    router.push({\n      pathname:\n        mode === "send"\n          ? "/(app)/services/pickup-send"\n          : "/(app)/services/pickup-receive",',
    '  if (isReviewEdit) {\n    savePickupDeliveryRouteUpdate(mode, {\n      pickupLat: formatCoordinate(pickup.point.lat),\n      pickupLng: formatCoordinate(pickup.point.lng),\n      pickupLabel: pickup.fullAddress || pickup.label,\n      deliveryLat: formatCoordinate(delivery.point.lat),\n      deliveryLng: formatCoordinate(delivery.point.lng),\n      deliveryLabel: delivery.fullAddress || delivery.label,\n      transportType: selectedTransport,\n      transportFareAmount: String(selectedQuote.amount),\n      routeDistanceKm: String(roadRoute?.distanceKm ?? ""),\n      routeDurationSeconds: String(roadRoute?.durationSeconds ?? ""),\n      accountMode,\n      servicePaymentMethod: paymentMethod,\n    });\n    router.back();\n    return;\n  }\n\n  try {\n    router.push({\n      pathname:\n        mode === "send"\n          ? "/(app)/services/pickup-send"\n          : "/(app)/services/pickup-receive",',
    'Return edited route to the existing Review screen rather than reopening intake');

  // -----------------------------------------------------------------------
  // Runner dispatch: permit retrying previously-offered runners on a new
  // five-minute cycle, reusing their unique job-offer row.
  // -----------------------------------------------------------------------
  const dispatchEngine = 'apps/runner/server/automatic-dispatch.ts';
  replaceOnce(dispatchEngine,
    '       AND NOT EXISTS (\n         SELECT 1\n         FROM public.runner_job_offers AS previous\n         WHERE previous.job_id = j.id\n           AND previous.runner_id = a.id\n       )',
    '       AND NOT EXISTS (\n         SELECT 1\n         FROM public.runner_job_offers AS previous\n         WHERE previous.job_id = j.id\n           AND previous.runner_id = a.id\n           AND previous.offer_status IN (\'offered\', \'accepted\')\n       )',
    'Allow expired, declined and withdrawn offers to be retried');
  replaceOnce(dispatchEngine,
    '       $4,\n       $5,\n       $6,\n       $7\n     )\n     RETURNING expires_at::text AS expires_at`,',
    '       $4,\n       $5,\n       $6,\n       $7\n     )\n     ON CONFLICT (job_id, runner_id) DO UPDATE SET\n       offer_status = \'offered\',\n       created_at = now(),\n       expires_at = EXCLUDED.expires_at,\n       responded_at = NULL,\n       distance_to_pickup_meters = EXCLUDED.distance_to_pickup_meters,\n       runner_rating_snapshot = EXCLUDED.runner_rating_snapshot,\n       runner_cancellation_rate_snapshot = EXCLUDED.runner_cancellation_rate_snapshot,\n       dispatch_rank = EXCLUDED.dispatch_rank\n     WHERE public.runner_job_offers.offer_status IN (\'declined\', \'expired\', \'withdrawn\')\n     RETURNING expires_at::text AS expires_at`,',
    'Reuse an old inactive offer row when retrying the same errand');

  const internalDispatch = 'app/api/internal/runner-dispatch/route.ts';
  replaceOnce(internalDispatch,
    "  if (\n    errand.status !== \"requested\" ||\n    errand.provider_id !== null\n  ) {\n    await markOutboxDelivered(item.id);\n\n    return \"delivered\";\n  }",
    "  if (errand.status !== \"requested\" || errand.provider_id !== null) {\n    // A cancellation can race with initial projection. Reconcile the\n    // Runner-side job before closing this outbox event.\n    if (errand.status === \"cancelled\" && errand.provider_id === null) {\n      const cancelClient = await runnerDatabasePool().connect();\n      try {\n        await cancelClient.query(\"BEGIN\");\n        const job = await cancelClient.query<{ id: string; status: string; accepted_runner_id: string | null }>(\n          \"SELECT id::text AS id, status, accepted_runner_id::text AS accepted_runner_id FROM public.runner_jobs WHERE customer_errand_ref = $1 FOR UPDATE\",\n          [errand.id],\n        );\n        const projectedJob = job.rows[0];\n        if (projectedJob && projectedJob.status === \"offered\" && !projectedJob.accepted_runner_id) {\n          await cancelClient.query(\"UPDATE public.runner_jobs SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1::uuid\", [projectedJob.id]);\n          await cancelClient.query(\"UPDATE public.runner_dispatch_state SET dispatch_status = 'cancelled', current_runner_id = NULL, next_attempt_at = NULL, updated_at = now() WHERE job_id = $1::uuid\", [projectedJob.id]);\n          await cancelClient.query(\"UPDATE public.runner_job_offers SET offer_status = 'withdrawn', responded_at = COALESCE(responded_at, now()) WHERE job_id = $1::uuid AND offer_status = 'offered'\", [projectedJob.id]);\n          await cancelClient.query(\"INSERT INTO public.runner_job_events (job_id, event_type, from_status, to_status, note) VALUES ($1::uuid, 'customer_cancelled', 'offered', 'cancelled', 'Customer cancelled before Runner acceptance.')\", [projectedJob.id]);\n        }\n        await cancelClient.query(\"COMMIT\");\n      } catch (cancelCause) {\n        await cancelClient.query(\"ROLLBACK\").catch(() => undefined);\n        throw cancelCause;\n      } finally {\n        cancelClient.release();\n      }\n    }\n    await markOutboxDelivered(item.id);\n    return \"delivered\";\n  }",
    'Ensure a cancelled Customer request cannot remain offered to Runners');

  replaceOnce(internalDispatch,
    '    // The dispatch engine and job projection share this transaction.\n   const customerCreatedAtMs = Number(',
    '    // Re-read Customer status after projecting the Runner job. Cancellation\n    // can happen while the original outbox event is being processed. Never\n    // send an offer from a stale Customer request.\n    const latestCustomerErrand = await customerDatabasePool().query<{ status: string }>(\n      "SELECT status FROM public.errands WHERE id = $1::uuid LIMIT 1",\n      [errand.id],\n    );\n    if (latestCustomerErrand.rows[0]?.status !== "requested") {\n      await client.query(\n        `UPDATE public.runner_jobs SET status = \'cancelled\', cancelled_at = now(), updated_at = now()\n         WHERE id = $1::uuid AND status = \'offered\' AND accepted_runner_id IS NULL`,\n        [jobId],\n      );\n      await client.query(\n        `INSERT INTO public.runner_dispatch_state (job_id, dispatch_status, search_deadline_at)\n         VALUES ($1::uuid, \'cancelled\', now() + interval \'5 minutes\')\n         ON CONFLICT (job_id) DO UPDATE SET dispatch_status = \'cancelled\', current_runner_id = NULL, next_attempt_at = NULL, exhausted_at = NULL, updated_at = now()`,\n        [jobId],\n      );\n      await client.query(\n        `UPDATE public.runner_job_offers SET offer_status = \'withdrawn\', responded_at = COALESCE(responded_at, now())\n         WHERE job_id = $1::uuid AND offer_status = \'offered\'`,\n        [jobId],\n      );\n      await client.query("COMMIT");\n      await markOutboxDelivered(item.id);\n      return "delivered";\n    }\n\n    // The dispatch engine and job projection share this transaction.\n   const customerCreatedAtMs = Number(',
    'Reconcile cancellation racing the initial automatic dispatch');

  // -----------------------------------------------------------------------
  // Customer lifecycle API: return authoritative Runner dispatch state.
  // -----------------------------------------------------------------------
  const lifecycleRoute = 'app/api/customer/errands/[id]/lifecycle/route.ts';
  replaceOnce(lifecycleRoute,
    'import { getCurrentUser } from "@/lib/auth";\nimport { query } from "@/lib/db";',
    'import { getCurrentUser } from "@/lib/auth";\nimport { query } from "@/lib/db";\nimport { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";',
    'Read Runner dispatch state without mixing the two databases');
  replaceOnce(lifecycleRoute,
    '  runner_errand_stage: string | null;\n};',
    '  runner_errand_stage: string | null;\n  created_at: string;\n};',
    'Include creation time for five-minute search fallback');
  replaceOnce(lifecycleRoute,
    '         e.status,\n         e.provider_id::text AS provider_id,',
    '         e.status,\n         e.created_at::text AS created_at,\n         e.provider_id::text AS provider_id,',
    'Read errand creation time');
  replaceOnce(lifecycleRoute,
    '    const status = String(errand.status);',
    '    const runnerDispatchResult = await runnerDatabasePool().query<{\n      job_status: string;\n      accepted_runner_id: string | null;\n      dispatch_status: string | null;\n      search_deadline_at: string | null;\n    }>(\n      `SELECT\n         j.status AS job_status,\n         j.accepted_runner_id::text AS accepted_runner_id,\n         d.dispatch_status,\n         d.search_deadline_at::text AS search_deadline_at\n       FROM public.runner_jobs AS j\n       LEFT JOIN public.runner_dispatch_state AS d ON d.job_id = j.id\n       WHERE j.customer_errand_ref = $1\n       LIMIT 1`,\n      [errand.id],\n    );\n    const runnerDispatch = runnerDispatchResult.rows[0] ?? null;\n    const inferredDeadline = new Date(Date.parse(errand.created_at) + 5 * 60 * 1000);\n    const searchDeadlineAt = runnerDispatch?.search_deadline_at ?? inferredDeadline.toISOString();\n    const secondsRemaining = Math.max(0, Math.ceil((Date.parse(searchDeadlineAt) - Date.now()) / 1000));\n    const dispatchStatus = runnerDispatch?.accepted_runner_id\n      ? (runnerDispatch.job_status === "cancelled" ? "cancelled" : "accepted")\n      : runnerDispatch?.dispatch_status === "cancelled" ? "cancelled"\n      : runnerDispatch?.dispatch_status === "exhausted" ? "exhausted"\n      : runnerDispatch?.job_status === "offered" ? "offering"\n      : "searching";\n\n    const status = String(errand.status);',
    'Read live dispatch status and authoritative five-minute deadline from Runner database');
  replaceOnce(lifecycleRoute,
    '    const canCancel =\n      CANCELLABLE_STATUSES.has(typedStatus) &&\n      !isAutomaticRunnerAssignment;',
    '    const canCancel =\n      CANCELLABLE_STATUSES.has(typedStatus) &&\n      dispatchStatus !== \"accepted\" &&\n      dispatchStatus !== \"cancelled\" &&\n      !isAutomaticRunnerAssignment;',
    'Disable waiting cancellation as soon as Runner acceptance is confirmed');
  replaceOnce(lifecycleRoute,
    '      runner,\n\n      access: {',
    '      runner,\n\n      dispatch: {\n        status: dispatchStatus,\n        searchDeadlineAt,\n        remainingSeconds: secondsRemaining,\n      },\n\n      access: {',
    'Expose Runner dispatch status to the customer app');

  // -----------------------------------------------------------------------
  // Retry endpoint — same Customer errand, same Runner job, new 5-minute
  // dispatch cycle. No errand recreation and no pricing changes.
  // -----------------------------------------------------------------------
  addFile(
    'app/api/customer/errands/[id]/retry-dispatch/route.ts',
    Buffer.from('aW1wb3J0IHsgTmV4dFJlc3BvbnNlIH0gZnJvbSAibmV4dC9zZXJ2ZXIiOwppbXBvcnQgeyBnZXRDdXJyZW50VXNlciB9IGZyb20gIkAvbGliL2F1dGgiOwppbXBvcnQgeyBkYXRhYmFzZVBvb2wgYXMgY3VzdG9tZXJEYXRhYmFzZVBvb2wgfSBmcm9tICJAL2xpYi9kYiI7CmltcG9ydCB7IGRhdGFiYXNlUG9vbCBhcyBydW5uZXJEYXRhYmFzZVBvb2wgfSBmcm9tICJAL2FwcHMvcnVubmVyL3NlcnZlci9kYiI7CgpleHBvcnQgY29uc3QgcnVudGltZSA9ICJub2RlanMiOwpleHBvcnQgY29uc3QgZHluYW1pYyA9ICJmb3JjZS1keW5hbWljIjsKZXhwb3J0IGNvbnN0IHJldmFsaWRhdGUgPSAwOwoKdHlwZSBDb250ZXh0ID0geyBwYXJhbXM6IFByb21pc2U8eyBpZDogc3RyaW5nIH0+IHwgeyBpZDogc3RyaW5nIH0gfTsKY29uc3QgaXNVdWlkID0gKHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgc3RyaW5nID0+IHR5cGVvZiB2YWx1ZSA9PT0gInN0cmluZyIgJiYgL15bMC05YS1mXXs4fS1bMC05YS1mXXs0fS1bMS04XVswLTlhLWZdezN9LVs4OWFiXVswLTlhLWZdezN9LVswLTlhLWZdezEyfSQvaS50ZXN0KHZhbHVlKTsKY29uc3QgZmFpbCA9IChtZXNzYWdlOiBzdHJpbmcsIHN0YXR1czogbnVtYmVyKSA9PiBOZXh0UmVzcG9uc2UuanNvbih7IGVycm9yOiBtZXNzYWdlIH0sIHsgc3RhdHVzLCBoZWFkZXJzOiB7ICJDYWNoZS1Db250cm9sIjogIm5vLXN0b3JlLCBwcml2YXRlIiB9IH0pOwoKZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIFBPU1QocmVxdWVzdDogUmVxdWVzdCwgY29udGV4dDogQ29udGV4dCkgewogIGNvbnN0IHVzZXIgPSBhd2FpdCBnZXRDdXJyZW50VXNlcihyZXF1ZXN0KS5jYXRjaCgoKSA9PiBudWxsKTsKICBpZiAoIXVzZXIpIHJldHVybiBmYWlsKCJBdXRoZW50aWNhdGlvbiBpcyByZXF1aXJlZC4iLCA0MDEpOwogIGlmICh1c2VyLnJvbGUgIT09ICJjdXN0b21lciIpIHJldHVybiBmYWlsKCJDdXN0b21lciBhY2Nlc3MgaXMgcmVxdWlyZWQuIiwgNDAzKTsKICBjb25zdCB7IGlkIH0gPSBhd2FpdCBjb250ZXh0LnBhcmFtczsKICBpZiAoIWlzVXVpZChpZCkpIHJldHVybiBmYWlsKCJJbnZhbGlkIGVycmFuZCBpZGVudGlmaWVyLiIsIDQwMCk7CgogIGNvbnN0IGN1c3RvbWVyID0gYXdhaXQgY3VzdG9tZXJEYXRhYmFzZVBvb2woKS5xdWVyeTx7IHN0YXR1czogc3RyaW5nIH0+KAogICAgIlNFTEVDVCBzdGF0dXMgRlJPTSBwdWJsaWMuZXJyYW5kcyBXSEVSRSBpZCA9ICQxOjp1dWlkIEFORCBjdXN0b21lcl9pZCA9ICQyIExJTUlUIDEiLAogICAgW2lkLCB1c2VyLmlkXSwKICApOwogIGlmICghY3VzdG9tZXIucm93c1swXSkgcmV0dXJuIGZhaWwoIkVycmFuZCBub3QgZm91bmQuIiwgNDA0KTsKICBpZiAoY3VzdG9tZXIucm93c1swXS5zdGF0dXMgIT09ICJyZXF1ZXN0ZWQiKSByZXR1cm4gZmFpbCgiVGhpcyBlcnJhbmQgaXMgbm8gbG9uZ2VyIHdhaXRpbmcgZm9yIGEgUnVubmVyLiIsIDQwOSk7CgogIGNvbnN0IHJ1bm5lckNsaWVudCA9IGF3YWl0IHJ1bm5lckRhdGFiYXNlUG9vbCgpLmNvbm5lY3QoKTsKICBsZXQgdHJhbnNhY3Rpb25PcGVuID0gZmFsc2U7CiAgdHJ5IHsKICAgIGF3YWl0IHJ1bm5lckNsaWVudC5xdWVyeSgiQkVHSU4iKTsKICAgIHRyYW5zYWN0aW9uT3BlbiA9IHRydWU7CiAgICBjb25zdCBqb2JSZXN1bHQgPSBhd2FpdCBydW5uZXJDbGllbnQucXVlcnk8eyBpZDogc3RyaW5nOyBzdGF0dXM6IHN0cmluZzsgYWNjZXB0ZWRfcnVubmVyX2lkOiBzdHJpbmcgfCBudWxsIH0+KAogICAgICAiU0VMRUNUIGlkOjp0ZXh0IEFTIGlkLCBzdGF0dXMsIGFjY2VwdGVkX3J1bm5lcl9pZDo6dGV4dCBBUyBhY2NlcHRlZF9ydW5uZXJfaWQgRlJPTSBwdWJsaWMucnVubmVyX2pvYnMgV0hFUkUgY3VzdG9tZXJfZXJyYW5kX3JlZiA9ICQxIEZPUiBVUERBVEUiLAogICAgICBbaWRdLAogICAgKTsKICAgIGNvbnN0IGpvYiA9IGpvYlJlc3VsdC5yb3dzWzBdOwogICAgaWYgKCFqb2IpIHsgYXdhaXQgcnVubmVyQ2xpZW50LnF1ZXJ5KCJST0xMQkFDSyIpOyB0cmFuc2FjdGlvbk9wZW4gPSBmYWxzZTsgcmV0dXJuIGZhaWwoIlJ1bm5lciBkaXNwYXRjaCBpcyBzdGlsbCBiZWluZyBpbml0aWFsaXplZC4gUmVmcmVzaCB0aGUgd2FpdGluZyBzY3JlZW4gYW5kIHRyeSBhZ2Fpbi4iLCA0MDkpOyB9CiAgICBpZiAoam9iLnN0YXR1cyAhPT0gIm9mZmVyZWQiIHx8IGpvYi5hY2NlcHRlZF9ydW5uZXJfaWQpIHsgYXdhaXQgcnVubmVyQ2xpZW50LnF1ZXJ5KCJST0xMQkFDSyIpOyB0cmFuc2FjdGlvbk9wZW4gPSBmYWxzZTsgcmV0dXJuIGZhaWwoIkEgUnVubmVyIGhhcyBhbHJlYWR5IGFjY2VwdGVkIG9yIHRoZSBlcnJhbmQgaXMgY2xvc2VkLiIsIDQwOSk7IH0KCiAgICBjb25zdCBzdGF0ZSA9IGF3YWl0IHJ1bm5lckNsaWVudC5xdWVyeTx7IGRpc3BhdGNoX3N0YXR1czogc3RyaW5nIH0+KAogICAgICAiU0VMRUNUIGRpc3BhdGNoX3N0YXR1cyBGUk9NIHB1YmxpYy5ydW5uZXJfZGlzcGF0Y2hfc3RhdGUgV0hFUkUgam9iX2lkID0gJDE6OnV1aWQgRk9SIFVQREFURSIsCiAgICAgIFtqb2IuaWRdLAogICAgKTsKICAgIGlmIChzdGF0ZS5yb3dzWzBdPy5kaXNwYXRjaF9zdGF0dXMgIT09ICJleGhhdXN0ZWQiKSB7IGF3YWl0IHJ1bm5lckNsaWVudC5xdWVyeSgiUk9MTEJBQ0siKTsgdHJhbnNhY3Rpb25PcGVuID0gZmFsc2U7IHJldHVybiBmYWlsKCJUaGUgZml2ZS1taW51dGUgUnVubmVyIHNlYXJjaCBoYXMgbm90IGV4cGlyZWQgeWV0LiIsIDQwOSk7IH0KCiAgICBhd2FpdCBydW5uZXJDbGllbnQucXVlcnkoCiAgICAgIGBVUERBVEUgcHVibGljLnJ1bm5lcl9qb2Jfb2ZmZXJzCiAgICAgICBTRVQgb2ZmZXJfc3RhdHVzID0gJ2V4cGlyZWQnLCByZXNwb25kZWRfYXQgPSBDT0FMRVNDRShyZXNwb25kZWRfYXQsIG5vdygpKQogICAgICAgV0hFUkUgam9iX2lkID0gJDE6OnV1aWQgQU5EIG9mZmVyX3N0YXR1cyA9ICdvZmZlcmVkJ2AsCiAgICAgIFtqb2IuaWRdLAogICAgKTsKICAgIGF3YWl0IHJ1bm5lckNsaWVudC5xdWVyeSgKICAgICAgYFVQREFURSBwdWJsaWMucnVubmVyX2Rpc3BhdGNoX3N0YXRlCiAgICAgICBTRVQgZGlzcGF0Y2hfc3RhdHVzID0gJ3NlYXJjaGluZycsIGN1cnJlbnRfcnVubmVyX2lkID0gTlVMTCwKICAgICAgICAgICBuZXh0X2F0dGVtcHRfYXQgPSBub3coKSwgc2VhcmNoX2RlYWRsaW5lX2F0ID0gbm93KCkgKyBpbnRlcnZhbCAnNSBtaW51dGVzJywKICAgICAgICAgICBleGhhdXN0ZWRfYXQgPSBOVUxMLCB1cGRhdGVkX2F0ID0gbm93KCkKICAgICAgIFdIRVJFIGpvYl9pZCA9ICQxOjp1dWlkYCwKICAgICAgW2pvYi5pZF0sCiAgICApOwogICAgYXdhaXQgcnVubmVyQ2xpZW50LnF1ZXJ5KCJDT01NSVQiKTsKICAgIHRyYW5zYWN0aW9uT3BlbiA9IGZhbHNlOwoKICAgIGF3YWl0IGN1c3RvbWVyRGF0YWJhc2VQb29sKCkucXVlcnkoCiAgICAgIGBVUERBVEUgcHVibGljLmN1c3RvbWVyX3J1bm5lcl9kaXNwYXRjaF9vdXRib3gKICAgICAgIFNFVCBzdGF0dXMgPSAncGVuZGluZycsIGF2YWlsYWJsZV9hdCA9IG5vdygpLCBsb2NrZWRfdW50aWwgPSBOVUxMLAogICAgICAgICAgIGxhc3RfZXJyb3IgPSBOVUxMLCB1cGRhdGVkX2F0ID0gbm93KCkKICAgICAgIFdIRVJFIGVycmFuZF9pZCA9ICQxOjp1dWlkYCwKICAgICAgW2lkXSwKICAgICk7CgogICAgY29uc3Qgc2VjcmV0ID0gcHJvY2Vzcy5lbnYuQ1JPTl9TRUNSRVQ/LnRyaW0oKTsKICAgIGlmICghc2VjcmV0KSByZXR1cm4gZmFpbCgiUnVubmVyIGRpc3BhdGNoIGNhbm5vdCBiZSByZXN0YXJ0ZWQgYmVjYXVzZSB0aGUgc2VydmVyIGRpc3BhdGNoIHNlY3JldCBpcyBtaXNzaW5nLiIsIDUwMyk7CiAgICBjb25zdCBiYXNlVXJsID0gcHJvY2Vzcy5lbnYuQVBQX1VSTD8udHJpbSgpIHx8IG5ldyBVUkwocmVxdWVzdC51cmwpLm9yaWdpbjsKICAgIGNvbnN0IGRpc3BhdGNoUmVzcG9uc2UgPSBhd2FpdCBmZXRjaChuZXcgVVJMKCIvYXBpL2ludGVybmFsL3J1bm5lci1kaXNwYXRjaCIsIGJhc2VVcmwpLCB7CiAgICAgIG1ldGhvZDogIlBPU1QiLAogICAgICBoZWFkZXJzOiB7ICJDb250ZW50LVR5cGUiOiAiYXBwbGljYXRpb24vanNvbiIsIEF1dGhvcml6YXRpb246IFxgQmVhcmVyIFwke3NlY3JldH1cYCB9LAogICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IGVycmFuZElkOiBpZCB9KSwKICAgICAgY2FjaGU6ICJuby1zdG9yZSIsCiAgICB9KTsKICAgIGlmICghZGlzcGF0Y2hSZXNwb25zZS5vaykgewogICAgICBjb25zdCBkZXRhaWwgPSBhd2FpdCBkaXNwYXRjaFJlc3BvbnNlLnRleHQoKS5jYXRjaCgoKSA9PiAiIik7CiAgICAgIGNvbnNvbGUuZXJyb3IoIltTYU1pIGN1c3RvbWVyIGRpc3BhdGNoIHJldHJ5XSBJbW1lZGlhdGUgd2FrZSBmYWlsZWQuIiwgZGlzcGF0Y2hSZXNwb25zZS5zdGF0dXMsIGRldGFpbC5zbGljZSgwLCA1MDApKTsKICAgICAgcmV0dXJuIGZhaWwoIlRoZSBSdW5uZXIgc2VhcmNoIGNvdWxkIG5vdCBiZSByZXN0YXJ0ZWQuIFBsZWFzZSB0cnkgYWdhaW4uIiwgNTAzKTsKICAgIH0KCiAgICByZXR1cm4gTmV4dFJlc3BvbnNlLmpzb24oeyBvazogdHJ1ZSwgbWVzc2FnZTogIlNhTWkgaGFzIHJlc3RhcnRlZCB0aGUgUnVubmVyIHNlYXJjaC4iLCBzdGF0dXM6ICJzZWFyY2hpbmciIH0sIHsgaGVhZGVyczogeyAiQ2FjaGUtQ29udHJvbCI6ICJuby1zdG9yZSIgfSB9KTsKICB9IGNhdGNoIChjYXVzZSkgewogICAgaWYgKHRyYW5zYWN0aW9uT3BlbikgYXdhaXQgcnVubmVyQ2xpZW50LnF1ZXJ5KCJST0xMQkFDSyIpLmNhdGNoKCgpID0+IHVuZGVmaW5lZCk7CiAgICBjb25zb2xlLmVycm9yKCJbU2FNaSBjdXN0b21lciBkaXNwYXRjaCByZXRyeV0iLCBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UubWVzc2FnZSA6ICJVbmtub3duIGVycm9yIik7CiAgICByZXR1cm4gZmFpbCgiVGhlIFJ1bm5lciBzZWFyY2ggY291bGQgbm90IGJlIHJlc3RhcnRlZC4iLCA1MDMpOwogIH0gZmluYWxseSB7CiAgICBydW5uZXJDbGllbnQucmVsZWFzZSgpOwogIH0KfQo=', 'base64').toString('utf8'),
    'Add same-errand Runner retry endpoint with a new five-minute server deadline',
  );

  // -----------------------------------------------------------------------
  // Cancel: withdraw any outstanding Runner offers in the Runner database.
  // -----------------------------------------------------------------------
  const cancelRoute = 'app/api/customer/errands/[id]/cancel/route.ts';
  replaceOnce(cancelRoute,
    'import { databasePool } from "@/lib/db";',
    'import { databasePool } from "@/lib/db";\nimport { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";',
    'Allow customer cancellation to stop automatic Runner offers');
  replaceOnce(cancelRoute,
    '    const updated = await client.query<{ id: string }>(\n      `UPDATE public.errands',
    '    // Stop the Runner-side search before committing the Customer cancellation.\n    // Runner acceptance locks the same job row, so an already accepted job\n    // cannot be cancelled by this pre-assignment action.\n    const runnerClient = await runnerDatabasePool().connect();\n    try {\n      await runnerClient.query("BEGIN");\n      const runnerJobResult = await runnerClient.query<{ id: string; status: string; accepted_runner_id: string | null }>(\n        `SELECT id::text AS id, status, accepted_runner_id::text AS accepted_runner_id\n         FROM public.runner_jobs WHERE customer_errand_ref = $1 FOR UPDATE`,\n        [errand.id],\n      );\n      const runnerJob = runnerJobResult.rows[0];\n      if (runnerJob && (runnerJob.status !== "offered" || runnerJob.accepted_runner_id)) {\n        await runnerClient.query("ROLLBACK");\n        await client.query("ROLLBACK");\n        transactionStarted = false;\n        return respond("A Runner has already accepted this errand. It can no longer be cancelled from the waiting screen.", 409);\n      }\n      if (runnerJob) {\n        await runnerClient.query(\n          `UPDATE public.runner_jobs SET status = \'cancelled\', cancelled_at = now(), updated_at = now()\n           WHERE id = $1::uuid AND status = \'offered\' AND accepted_runner_id IS NULL`,\n          [runnerJob.id],\n        );\n        await runnerClient.query(\n          `UPDATE public.runner_dispatch_state SET dispatch_status = \'cancelled\', current_runner_id = NULL,\n           next_attempt_at = NULL, exhausted_at = NULL, updated_at = now() WHERE job_id = $1::uuid`,\n          [runnerJob.id],\n        );\n        await runnerClient.query(\n          `UPDATE public.runner_job_offers SET offer_status = \'withdrawn\', responded_at = COALESCE(responded_at, now())\n           WHERE job_id = $1::uuid AND offer_status = \'offered\'`,\n          [runnerJob.id],\n        );\n        await runnerClient.query(\n          `INSERT INTO public.runner_job_events (job_id, event_type, from_status, to_status, note)\n           VALUES ($1::uuid, \'customer_cancelled\', \'offered\', \'cancelled\', \'Customer cancelled while waiting for Runner acceptance.\')`,\n          [runnerJob.id],\n        );\n        await runnerClient.query(\n          `INSERT INTO public.runner_job_cancellations (job_id, customer_errand_ref, runner_id, cancelled_by, cancellation_stage, reason_code, reason)\n           VALUES ($1::uuid, $2, NULL, \'customer\', \'offered\', \'customer_cancelled_before_acceptance\', $3)`,\n          [runnerJob.id, errand.id, cancellationReason],\n        );\n      }\n      await runnerClient.query("COMMIT");\n    } catch (runnerCause) {\n      await runnerClient.query("ROLLBACK").catch(() => undefined);\n      throw runnerCause;\n    } finally {\n      runnerClient.release();\n    }\n\n    const updated = await client.query<{ id: string }>(\n      `UPDATE public.errands',
    'Stop Runner job, dispatch state and any live offers before Customer cancellation update');
  replaceOnce(cancelRoute,
    '    await client.query("COMMIT");\n    transactionStarted = false;\n\n    return NextResponse.json(',
    '    await client.query(\n      `UPDATE public.customer_runner_dispatch_outbox\n       SET status = \'pending\', available_at = now(), locked_until = NULL, last_error = NULL, updated_at = now()\n       WHERE errand_id = $1::uuid`,\n      [errand.id],\n    );\n\n    await client.query("COMMIT");\n    transactionStarted = false;\n\n    const dispatchSecret = process.env.CRON_SECRET?.trim();\n    if (dispatchSecret) {\n      const dispatchBaseUrl = process.env.APP_URL?.trim() || new URL(request.url).origin;\n      void fetch(new URL("/api/internal/runner-dispatch", dispatchBaseUrl), {\n        method: "POST",\n        headers: { "Content-Type": "application/json", Authorization: "Bearer " + dispatchSecret },\n        body: JSON.stringify({ errandId: errand.id }),\n        cache: "no-store",\n      }).catch((wakeError) => console.error("[SaMi cancellation] Runner dispatch reconciliation wake failed.", wakeError instanceof Error ? wakeError.message : "Unknown error"));\n    }\n\n    return NextResponse.json(',
    'Requeue cancellation reconciliation and wake Runner dispatch immediately');

  // -----------------------------------------------------------------------
  // Mobile lifecycle types and API parser.
  // -----------------------------------------------------------------------
  const lifecycleTypes = 'apps/mobile/src/features/errands/customer-lifecycle.ts';
  replaceOnce(lifecycleTypes,
    'export type CustomerErrandLifecycle = {\n  errand: {',
    'export type CustomerErrandDispatchStatus =\n  | "searching"\n  | "offering"\n  | "accepted"\n  | "exhausted"\n  | "cancelled";\n\nexport type CustomerErrandLifecycle = {\n  dispatch: {\n    status: CustomerErrandDispatchStatus;\n    searchDeadlineAt: string;\n    remainingSeconds: number;\n  };\n  errand: {',
    'Add authoritative dispatch state to customer lifecycle model');
  const lifecycleApi = 'apps/mobile/src/features/errands/customer-lifecycle-api.ts';
  replaceOnce(lifecycleApi,
    '  CustomerErrandLifecycleResponse,\n  CustomerErrandStatus,',
    '  CustomerErrandLifecycleResponse,\n  CustomerErrandDispatchStatus,\n  CustomerErrandStatus,',
    'Import dispatch status type');
  replaceOnce(lifecycleApi,
    '  const parsedRunner = parseRunner(data.runner);',
    '  const parsedRunner = parseRunner(data.runner);\n\n  const rawDispatch =\n    typeof data.dispatch === "object" && data.dispatch !== null && !Array.isArray(data.dispatch)\n      ? data.dispatch as Record<string, unknown>\n      : {};\n  const dispatchStatus = requireNonEmptyString(\n    rawDispatch.status ?? "searching",\n    "Runner dispatch status",\n  ) as CustomerErrandDispatchStatus;\n  if (!["searching", "offering", "accepted", "exhausted", "cancelled"].includes(dispatchStatus)) {\n    throw new Error("The customer lifecycle response has an unsupported dispatch status.");\n  }\n  const searchDeadlineAt = requireNonEmptyString(\n    rawDispatch.searchDeadlineAt,\n    "Runner search deadline",\n  );\n  if (!Number.isFinite(Date.parse(searchDeadlineAt))) {\n    throw new Error("The customer lifecycle response has an invalid Runner search deadline.");\n  }\n  const remainingSeconds = Number(rawDispatch.remainingSeconds ?? 0);\n  if (!Number.isFinite(remainingSeconds) || remainingSeconds < 0) {\n    throw new Error("The customer lifecycle response has an invalid remaining search time.");\n  }',
    'Parse trusted Runner dispatch status and deadline');
  replaceOnce(lifecycleApi,
    '  return {\n    errand: {\n      id,',
    '  return {\n    dispatch: {\n      status: dispatchStatus,\n      searchDeadlineAt,\n      remainingSeconds: Math.floor(remainingSeconds),\n    },\n    errand: {\n      id,',
    'Return dispatch state to waiting screen');
  replaceOnce(lifecycleApi,
    'export async function refreshCustomerErrandLifecycle(\n  errandId: string,\n): Promise<CustomerErrandLifecycle> {\n  return getCustomerErrandLifecycle(errandId);\n}',
    'export async function retryCustomerErrandDispatch(\n  errandId: string,\n): Promise<void> {\n  await apiRequest<{ ok: true; status: "searching" }>(\n    `${errandEndpoint(errandId)}/retry-dispatch`,\n    { method: "POST" },\n  );\n}\n\nexport async function refreshCustomerErrandLifecycle(\n  errandId: string,\n): Promise<CustomerErrandLifecycle> {\n  return getCustomerErrandLifecycle(errandId);\n}',
    'Expose same-errand Runner retry action');

  // Hook already polls requested status. Also expose dispatch to waiting UI.
  const lifecycleHook = 'apps/mobile/src/features/errands/useCustomerErrandLifecycle.ts';
  replaceOnce(lifecycleHook,
    '    stage: lifecycle?.errand.stage ?? null,\n\n    permissions,',
    '    stage: lifecycle?.errand.stage ?? null,\n\n    dispatch: lifecycle?.dispatch ?? null,\n\n    permissions,',
    'Expose dispatch status from lifecycle hook');

  // -----------------------------------------------------------------------
  // Waiting screen and full-screen Live Tracking screen.
  // -----------------------------------------------------------------------
  addFile(
    'apps/mobile/src/components/CustomerRunnerWaitingScreen.tsx',
    Buffer.from('aW1wb3J0IHsgdXNlRWZmZWN0LCB1c2VNZW1vLCB1c2VTdGF0ZSB9IGZyb20gInJlYWN0IjsKaW1wb3J0IHsgQWN0aXZpdHlJbmRpY2F0b3IsIFByZXNzYWJsZSwgU2FmZUFyZWFWaWV3LCBTY3JvbGxWaWV3LCBTdGF0dXNCYXIsIFRleHQsIFZpZXcgfSBmcm9tICJyZWFjdC1uYXRpdmUiOwppbXBvcnQgeyByb3V0ZXIsIHVzZUxvY2FsU2VhcmNoUGFyYW1zIH0gZnJvbSAiZXhwby1yb3V0ZXIiOwppbXBvcnQgeyBJb25pY29ucyB9IGZyb20gIkBleHBvL3ZlY3Rvci1pY29ucyI7CmltcG9ydCB7IHVzZVNhTWlUaGVtZSB9IGZyb20gIkAvdGhlbWUiOwppbXBvcnQgeyByZXRyeUN1c3RvbWVyRXJyYW5kRGlzcGF0Y2ggfSBmcm9tICJAL2ZlYXR1cmVzL2VycmFuZHMvY3VzdG9tZXItbGlmZWN5Y2xlLWFwaSI7CmltcG9ydCB7IHVzZUN1c3RvbWVyRXJyYW5kTGlmZWN5Y2xlIH0gZnJvbSAiQC9mZWF0dXJlcy9lcnJhbmRzL3VzZUN1c3RvbWVyRXJyYW5kTGlmZWN5Y2xlIjsKCmV4cG9ydCBkZWZhdWx0IGZ1bmN0aW9uIEN1c3RvbWVyUnVubmVyV2FpdGluZ1NjcmVlbigpIHsKICBjb25zdCBwYXJhbXMgPSB1c2VMb2NhbFNlYXJjaFBhcmFtczx7IGlkPzogc3RyaW5nIHwgc3RyaW5nW107IHB1YmxpY0NvZGU/OiBzdHJpbmc7IHBheW1lbnROb3RpY2U/OiBzdHJpbmc7IHBheW1lbnROZWVkc0F0dGVudGlvbj86IHN0cmluZyB9PigpOwogIGNvbnN0IGlkID0gQXJyYXkuaXNBcnJheShwYXJhbXMuaWQpID8gcGFyYW1zLmlkWzBdIDogcGFyYW1zLmlkIHx8ICIiOwogIGNvbnN0IHsgY29sb3JzLCBjb21tb24sIHNwYWNpbmcsIGlzRGFyaywgc2hvd092ZXJsYXksIGhpZGVPdmVybGF5IH0gPSB1c2VTYU1pVGhlbWUoKTsKICBjb25zdCBsaWZlY3ljbGUgPSB1c2VDdXN0b21lckVycmFuZExpZmVjeWNsZSh7IGVycmFuZElkOiBpZCwgcG9sbGluZ0ludGVydmFsOiA0MDAwIH0pOwogIGNvbnN0IFtyZXRyeWluZywgc2V0UmV0cnlpbmddID0gdXNlU3RhdGUoZmFsc2UpOwogIGNvbnN0IFtjYW5jZWxsaW5nLCBzZXRDYW5jZWxsaW5nXSA9IHVzZVN0YXRlKGZhbHNlKTsKICBjb25zdCBzZWNvbmRzTGVmdCA9IGxpZmVjeWNsZS5kaXNwYXRjaD8ucmVtYWluaW5nU2Vjb25kcyA/PyAzMDA7CiAgY29uc3QgcGF5bWVudE5vdGljZSA9IHR5cGVvZiBwYXJhbXMucGF5bWVudE5vdGljZSA9PT0gInN0cmluZyIgPyBwYXJhbXMucGF5bWVudE5vdGljZSA6ICIiOwogIGNvbnN0IGZvcm1hdHRlZFRpbWUgPSB1c2VNZW1vKCgpID0+IHsKICAgIGNvbnN0IG1pbnV0ZXMgPSBNYXRoLmZsb29yKHNlY29uZHNMZWZ0IC8gNjApOwogICAgY29uc3Qgc2Vjb25kcyA9IHNlY29uZHNMZWZ0ICUgNjA7CiAgICByZXR1cm4gbWludXRlcyA+IDAgPyBgJHttaW51dGVzfToke1N0cmluZyhzZWNvbmRzKS5wYWRTdGFydCgyLCAiMCIpfWAgOiBgMDoke1N0cmluZyhzZWNvbmRzKS5wYWRTdGFydCgyLCAiMCIpfWA7CiAgfSwgW3NlY29uZHNMZWZ0XSk7CgogIHVzZUVmZmVjdCgoKSA9PiB7CiAgICBpZiAoIWlkIHx8ICFsaWZlY3ljbGUubGlmZWN5Y2xlIHx8ICFsaWZlY3ljbGUuZGlzcGF0Y2gpIHJldHVybjsKICAgIGNvbnN0IGFjY2VwdGVkID0gbGlmZWN5Y2xlLmRpc3BhdGNoLnN0YXR1cyA9PT0gImFjY2VwdGVkIiAmJgogICAgICBbImFjY2VwdGVkIiwgImluX3Byb2dyZXNzIiwgImNvbXBsZXRpb25fc3VibWl0dGVkIl0uaW5jbHVkZXMobGlmZWN5Y2xlLnN0YXR1cyB8fCAiIikgJiYKICAgICAgbGlmZWN5Y2xlLnJ1bm5lciAhPT0gbnVsbDsKICAgIGlmIChhY2NlcHRlZCkgewogICAgICByb3V0ZXIucmVwbGFjZSh7IHBhdGhuYW1lOiAiLyhhcHApL2VycmFuZC9baWRdL3RyYWNraW5nIiwgcGFyYW1zOiB7IGlkIH0gfSBhcyBuZXZlcik7CiAgICAgIHJldHVybjsKICAgIH0KICAgIGlmIChsaWZlY3ljbGUuc3RhdHVzID09PSAiY2FuY2VsbGVkIikgewogICAgICByb3V0ZXIucmVwbGFjZSh7IHBhdGhuYW1lOiAiLyhhcHApL2VycmFuZC9baWRdIiwgcGFyYW1zOiB7IGlkLCBkZXRhaWxzOiAiMSIgfSB9IGFzIG5ldmVyKTsKICAgIH0KICB9LCBbaWQsIGxpZmVjeWNsZS5saWZlY3ljbGUsIGxpZmVjeWNsZS5kaXNwYXRjaCwgbGlmZWN5Y2xlLnN0YXR1cywgbGlmZWN5Y2xlLnJ1bm5lcl0pOwoKICBhc3luYyBmdW5jdGlvbiByZXRyeVNlYXJjaCgpIHsKICAgIGlmIChyZXRyeWluZyB8fCAhaWQpIHJldHVybjsKICAgIHNldFJldHJ5aW5nKHRydWUpOwogICAgdHJ5IHsKICAgICAgYXdhaXQgcmV0cnlDdXN0b21lckVycmFuZERpc3BhdGNoKGlkKTsKICAgICAgYXdhaXQgbGlmZWN5Y2xlLnJlZnJlc2goKTsKICAgICAgc2hvd092ZXJsYXkoeyB0eXBlOiAic3VjY2VzcyIsIHRpdGxlOiAiUnVubmVyIHNlYXJjaCByZXN0YXJ0ZWQiLCBtZXNzYWdlOiAiU2FNaSBpcyBsb29raW5nIGZvciBhIFJ1bm5lciBhZ2Fpbi4iLCBzaG93U3RhdGU6IHRydWUsIHByaW1hcnlBY3Rpb246IHsgbGFiZWw6ICJDb250aW51ZSIsIG9uQ2xpY2s6IGhpZGVPdmVybGF5IH0gfSk7CiAgICB9IGNhdGNoIChlcnJvcikgewogICAgICBzaG93T3ZlcmxheSh7IHR5cGU6ICJlcnJvciIsIHRpdGxlOiAiQ291bGQgbm90IHJldHJ5IiwgbWVzc2FnZTogZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiAiU2FNaSBjb3VsZCBub3QgcmVzdGFydCBSdW5uZXIgZGlzcGF0Y2guIFBsZWFzZSB0cnkgYWdhaW4uIiwgc2hvd1N0YXRlOiBmYWxzZSB9KTsKICAgIH0gZmluYWxseSB7IHNldFJldHJ5aW5nKGZhbHNlKTsgfQogIH0KCiAgYXN5bmMgZnVuY3Rpb24gY2FuY2VsU2VhcmNoKCkgewogICAgaWYgKGNhbmNlbGxpbmcgfHwgIWlkKSByZXR1cm47CiAgICBzaG93T3ZlcmxheSh7CiAgICAgIHR5cGU6ICJ3YXJuaW5nIiwgdGl0bGU6ICJDYW5jZWwgdGhpcyBkZWxpdmVyeT8iLCBtZXNzYWdlOiAiU2FNaSB3aWxsIHN0b3AgdGhlIGFjdGl2ZSBSdW5uZXIgc2VhcmNoIGFuZCB3aXRoZHJhdyBhbnkgb3V0c3RhbmRpbmcgb2ZmZXIuIFRoaXMgcmVxdWVzdCB3aWxsIGJlIGNhbmNlbGxlZC4iLCBzaG93U3RhdGU6IGZhbHNlLAogICAgICBwcmltYXJ5QWN0aW9uOiB7IGxhYmVsOiAiQ2FuY2VsIGRlbGl2ZXJ5Iiwgb25DbGljazogYXN5bmMgKCkgPT4gewogICAgICAgIGhpZGVPdmVybGF5KCk7IHNldENhbmNlbGxpbmcodHJ1ZSk7CiAgICAgICAgY29uc3Qgb2sgPSBhd2FpdCBsaWZlY3ljbGUuY2FuY2VsKHsgcmVhc29uOiAiQ3VzdG9tZXIgY2FuY2VsbGVkIHdoaWxlIHdhaXRpbmcgZm9yIFJ1bm5lciBhY2NlcHRhbmNlLiIgfSk7CiAgICAgICAgc2V0Q2FuY2VsbGluZyhmYWxzZSk7CiAgICAgICAgaWYgKG9rKSByb3V0ZXIucmVwbGFjZSh7IHBhdGhuYW1lOiAiLyhhcHApL2VycmFuZC9baWRdIiwgcGFyYW1zOiB7IGlkLCBkZXRhaWxzOiAiMSIgfSB9IGFzIG5ldmVyKTsKICAgICAgICBlbHNlIHNob3dPdmVybGF5KHsgdHlwZTogImVycm9yIiwgdGl0bGU6ICJDYW5jZWxsYXRpb24gZmFpbGVkIiwgbWVzc2FnZTogbGlmZWN5Y2xlLmVycm9yIHx8ICJTYU1pIGNvdWxkIG5vdCBjYW5jZWwgdGhpcyBkZWxpdmVyeS4gUmVmcmVzaCBhbmQgdHJ5IGFnYWluLiIsIHNob3dTdGF0ZTogZmFsc2UgfSk7CiAgICAgIH0gfSwKICAgICAgc2Vjb25kYXJ5QWN0aW9uOiB7IGxhYmVsOiAiS2VlcCB3YWl0aW5nIiwgb25DbGljazogaGlkZU92ZXJsYXkgfSwKICAgIH0pOwogIH0KCiAgY29uc3QgZXhoYXVzdGVkID0gbGlmZWN5Y2xlLmRpc3BhdGNoPy5zdGF0dXMgPT09ICJleGhhdXN0ZWQiOwogIGNvbnN0IGFjY2VwdGVkQnV0U3luY2luZyA9IGxpZmVjeWNsZS5kaXNwYXRjaD8uc3RhdHVzID09PSAiYWNjZXB0ZWQiICYmICFsaWZlY3ljbGUucnVubmVyOwogIGNvbnN0IGNhbmNlbGxlZCA9IGxpZmVjeWNsZS5kaXNwYXRjaD8uc3RhdHVzID09PSAiY2FuY2VsbGVkIiB8fCBsaWZlY3ljbGUuc3RhdHVzID09PSAiY2FuY2VsbGVkIjsKICBjb25zdCBidXN5ID0gbGlmZWN5Y2xlLmxvYWRpbmcgfHwgbGlmZWN5Y2xlLnJlZnJlc2hpbmc7CgogIHJldHVybiAoCiAgICA8U2FmZUFyZWFWaWV3IHN0eWxlPXtbY29tbW9uLnNjcmVlbiwgeyBiYWNrZ3JvdW5kQ29sb3I6IGNvbG9ycy5wYXBlciB9XX0+CiAgICAgIDxTdGF0dXNCYXIgYmFyU3R5bGU9e2lzRGFyayA/ICJsaWdodC1jb250ZW50IiA6ICJkYXJrLWNvbnRlbnQifSAvPgogICAgICA8U2Nyb2xsVmlldyBjb250ZW50Q29udGFpbmVyU3R5bGU9e1tjb21tb24uY29udGVudCwgeyBmbGV4R3JvdzogMSwganVzdGlmeUNvbnRlbnQ6ICJjZW50ZXIiLCBwYWRkaW5nQm90dG9tOiBzcGFjaW5nLnh4eGwgfV19PgogICAgICAgIDxWaWV3IHN0eWxlPXt7IGFsaWduSXRlbXM6ICJjZW50ZXIiLCBnYXA6IHNwYWNpbmcubGcsIG1hcmdpbkJvdHRvbTogc3BhY2luZy54bCB9fT4KICAgICAgICAgIDxWaWV3IHN0eWxlPXt7IHdpZHRoOiA3NiwgaGVpZ2h0OiA3NiwgYm9yZGVyUmFkaXVzOiAyNCwgYmFja2dyb3VuZENvbG9yOiBjb2xvcnMubmF2eSA9PT0gIiNBOEM5RjQiID8gIiMwMDA1MzUiIDogIiMwMDA1MzUiLCBhbGlnbkl0ZW1zOiAiY2VudGVyIiwganVzdGlmeUNvbnRlbnQ6ICJjZW50ZXIiIH19PgogICAgICAgICAgICA8VGV4dCBzdHlsZT17eyBjb2xvcjogIiNGRkZGRkYiLCBmb250V2VpZ2h0OiAiOTAwIiwgZm9udFNpemU6IDIzLCBsZXR0ZXJTcGFjaW5nOiAtMSB9fT5TYU1pPC9UZXh0PgogICAgICAgICAgPC9WaWV3PgogICAgICAgICAgPFRleHQgc3R5bGU9e1tjb21tb24uZXllYnJvdywgeyB0ZXh0QWxpZ246ICJjZW50ZXIiIH1dfT5QSUNLIFVQICYgREVMSVZFUjwvVGV4dD4KICAgICAgICAgIDxUZXh0IHN0eWxlPXtbY29tbW9uLnRpdGxlLCB7IHRleHRBbGlnbjogImNlbnRlciIsIGZvbnRTaXplOiAyNSB9XX0+e2V4aGF1c3RlZCA/ICJObyBSdW5uZXIgYXZhaWxhYmxlIiA6IGNhbmNlbGxlZCA/ICJEZWxpdmVyeSBjYW5jZWxsZWQiIDogYWNjZXB0ZWRCdXRTeW5jaW5nID8gIlJ1bm5lciBhY2NlcHRlZCIgOiAiRmluZGluZyB5b3VyIFJ1bm5lciJ9PC9UZXh0PgogICAgICAgICAgPFRleHQgc3R5bGU9e1tjb21tb24uc3VidGl0bGUsIHsgdGV4dEFsaWduOiAiY2VudGVyIiB9XX0+e2V4aGF1c3RlZCA/ICJXZSBjb3VsZG4ndCBmaW5kIGFuIGF2YWlsYWJsZSBSdW5uZXIgd2l0aGluIGZpdmUgbWludXRlcy4gWW91IGNhbiByZXRyeSB0aGlzIHNhbWUgZGVsaXZlcnkuIiA6IGNhbmNlbGxlZCA/ICJZb3VyIFJ1bm5lciBzZWFyY2ggaGFzIGJlZW4gc3RvcHBlZC4iIDogYWNjZXB0ZWRCdXRTeW5jaW5nID8gIkEgUnVubmVyIGhhcyBhY2NlcHRlZC4gU2FNaSBpcyBjb25uZWN0aW5nIHRoZSBhY2NlcHRlZCBSdW5uZXIgZGV0YWlscyBiZWZvcmUgb3BlbmluZyBMaXZlIFRyYWNraW5nLiIgOiAiU2FNaSBpcyBtYXRjaGluZyB5b3VyIGRlbGl2ZXJ5IHdpdGggYW4gZWxpZ2libGUgbmVhcmJ5IFJ1bm5lci4gV2XigJlsbCBtb3ZlIHRvIExpdmUgVHJhY2tpbmcgYXMgc29vbiBhcyBhIFJ1bm5lciBhY2NlcHRzLiJ9PC9UZXh0PgogICAgICAgIDwvVmlldz4KCiAgICAgICAgPFZpZXcgc3R5bGU9e1tjb21tb24uY2FyZCwgeyBhbGlnbkl0ZW1zOiAiY2VudGVyIiwgcGFkZGluZ1ZlcnRpY2FsOiBzcGFjaW5nLnhsLCBnYXA6IHNwYWNpbmcubWQgfV19PgogICAgICAgICAge2V4aGF1c3RlZCA/ICgKICAgICAgICAgICAgPFZpZXcgc3R5bGU9e3sgd2lkdGg6IDYyLCBoZWlnaHQ6IDYyLCBib3JkZXJSYWRpdXM6IDMxLCBiYWNrZ3JvdW5kQ29sb3I6IGNvbG9ycy53YXJuaW5nU29mdCwgYWxpZ25JdGVtczogImNlbnRlciIsIGp1c3RpZnlDb250ZW50OiAiY2VudGVyIiB9fT48SW9uaWNvbnMgbmFtZT0ic2VhcmNoLW91dGxpbmUiIHNpemU9ezMwfSBjb2xvcj17Y29sb3JzLndhcm5pbmd9IC8+PC9WaWV3PgogICAgICAgICAgKSA6IGNhbmNlbGxlZCA/ICgKICAgICAgICAgICAgPFZpZXcgc3R5bGU9e3sgd2lkdGg6IDYyLCBoZWlnaHQ6IDYyLCBib3JkZXJSYWRpdXM6IDMxLCBiYWNrZ3JvdW5kQ29sb3I6IGNvbG9ycy5kYW5nZXJTb2Z0LCBhbGlnbkl0ZW1zOiAiY2VudGVyIiwganVzdGlmeUNvbnRlbnQ6ICJjZW50ZXIiIH19PjxJb25pY29ucyBuYW1lPSJjbG9zZS1jaXJjbGUtb3V0bGluZSIgc2l6ZT17MzB9IGNvbG9yPXtjb2xvcnMucmVkfSAvPjwvVmlldz4KICAgICAgICAgICkgOiA8QWN0aXZpdHlJbmRpY2F0b3Igc2l6ZT0ibGFyZ2UiIGNvbG9yPXtjb2xvcnMuYmx1ZX0gLz59CiAgICAgICAgICA8VGV4dCBzdHlsZT17eyBjb2xvcjogY29sb3JzLnRleHQsIGZvbnRTaXplOiAxNiwgZm9udFdlaWdodDogIjkwMCIgfX0+e2V4aGF1c3RlZCA/ICJTZWFyY2ggd2luZG93IGVuZGVkIiA6IGNhbmNlbGxlZCA/ICJTZWFyY2ggc3RvcHBlZCIgOiBhY2NlcHRlZEJ1dFN5bmNpbmcgPyAiQ29ubmVjdGluZyB5b3VyIFJ1bm5lciIgOiAiU2VhcmNoaW5nIG5lYXJieSBSdW5uZXJzIn08L1RleHQ+CiAgICAgICAgICB7IWV4aGF1c3RlZCAmJiAhY2FuY2VsbGVkICYmICFhY2NlcHRlZEJ1dFN5bmNpbmcgPyA8VGV4dCBzdHlsZT17eyBjb2xvcjogY29sb3JzLm5hdnksIGZvbnRTaXplOiAzMiwgZm9udFdlaWdodDogIjkwMCIsIGZvbnRWYXJpYW50OiBbInRhYnVsYXItbnVtcyJdIH19Pntmb3JtYXR0ZWRUaW1lfTwvVGV4dD4gOiBudWxsfQogICAgICAgICAgeyFleGhhdXN0ZWQgJiYgIWNhbmNlbGxlZCAmJiAhYWNjZXB0ZWRCdXRTeW5jaW5nID8gPFRleHQgc3R5bGU9e2NvbW1vbi5zdWJ0aXRsZX0+VGltZSByZW1haW5pbmcgaW4gdGhpcyBzZWFyY2g8L1RleHQ+IDogbnVsbH0KICAgICAgICAgIDxWaWV3IHN0eWxlPXt7IHdpZHRoOiAiMTAwJSIsIGhlaWdodDogNywgYm9yZGVyUmFkaXVzOiA5LCBiYWNrZ3JvdW5kQ29sb3I6IGNvbG9ycy5ibHVlU29mdCwgb3ZlcmZsb3c6ICJoaWRkZW4iIH19PgogICAgICAgICAgICA8VmlldyBzdHlsZT17eyBoZWlnaHQ6IDcsIHdpZHRoOiBgJHtNYXRoLm1heCgwLCBNYXRoLm1pbigxMDAsIChzZWNvbmRzTGVmdCAvIDMwMCkgKiAxMDApKX0lYCwgYmFja2dyb3VuZENvbG9yOiBjb2xvcnMuYmx1ZSwgYm9yZGVyUmFkaXVzOiA5IH19IC8+CiAgICAgICAgICA8L1ZpZXc+CiAgICAgICAgICA8VGV4dCBzdHlsZT17W2NvbW1vbi5zdWJ0aXRsZSwgeyB0ZXh0QWxpZ246ICJjZW50ZXIiLCBmb250U2l6ZTogMTIgfV19PlJlZmVyZW5jZToge3BhcmFtcy5wdWJsaWNDb2RlIHx8IGxpZmVjeWNsZS5saWZlY3ljbGU/LmVycmFuZC5wdWJsaWNDb2RlIHx8IGlkfTwvVGV4dD4KICAgICAgICA8L1ZpZXc+CgogICAgICAgIHtwYXltZW50Tm90aWNlID8gPFZpZXcgc3R5bGU9e1tjb21tb24uY2FyZCwgeyBnYXA6IHNwYWNpbmcueHMgfV19PjxUZXh0IHN0eWxlPXtjb21tb24ubGFiZWx9PlBheW1lbnQgdXBkYXRlPC9UZXh0PjxUZXh0IHN0eWxlPXtjb21tb24uc3VidGl0bGV9PntwYXltZW50Tm90aWNlfTwvVGV4dD48L1ZpZXc+IDogbnVsbH0KICAgICAgICB7bGlmZWN5Y2xlLmVycm9yID8gPFRleHQgc3R5bGU9e2NvbW1vbi5lcnJvcn0+e2xpZmVjeWNsZS5lcnJvcn08L1RleHQ+IDogbnVsbH0KICAgICAgICB7YnVzeSAmJiAhbGlmZWN5Y2xlLmxpZmVjeWNsZSA/IDxBY3Rpdml0eUluZGljYXRvciBjb2xvcj17Y29sb3JzLmJsdWV9IC8+IDogbnVsbH0KCiAgICAgICAge2V4aGF1c3RlZCA/ICgKICAgICAgICAgIDxQcmVzc2FibGUgZGlzYWJsZWQ9e3JldHJ5aW5nfSBvblByZXNzPXtyZXRyeVNlYXJjaH0gc3R5bGU9e1tjb21tb24ucHJpbWFyeUJ1dHRvbiwgcmV0cnlpbmcgJiYgeyBvcGFjaXR5OiAwLjYgfV19PgogICAgICAgICAgICB7cmV0cnlpbmcgPyA8QWN0aXZpdHlJbmRpY2F0b3IgY29sb3I9e2NvbW1vbi5wcmltYXJ5QnV0dG9uVGV4dC5jb2xvcn0gLz4gOiA8VGV4dCBzdHlsZT17Y29tbW9uLnByaW1hcnlCdXR0b25UZXh0fT5SZXRyeSBSdW5uZXIgc2VhcmNoPC9UZXh0Pn0KICAgICAgICAgIDwvUHJlc3NhYmxlPgogICAgICAgICkgOiBudWxsfQogICAgICAgIHshZXhoYXVzdGVkICYmICFjYW5jZWxsZWQgJiYgIWFjY2VwdGVkQnV0U3luY2luZyA/ICgKICAgICAgICAgIDxQcmVzc2FibGUgZGlzYWJsZWQ9e2NhbmNlbGxpbmd9IG9uUHJlc3M9e2NhbmNlbFNlYXJjaH0gc3R5bGU9e2NvbW1vbi5zZWNvbmRhcnlCdXR0b259PgogICAgICAgICAgICA8VGV4dCBzdHlsZT17Y29tbW9uLnNlY29uZGFyeUJ1dHRvblRleHR9PntjYW5jZWxsaW5nID8gIkNhbmNlbGxpbmfigKYiIDogIkNhbmNlbCBkZWxpdmVyeSJ9PC9UZXh0PgogICAgICAgICAgPC9QcmVzc2FibGU+CiAgICAgICAgKSA6IG51bGx9CiAgICAgICAge2NhbmNlbGxlZCA/IDxQcmVzc2FibGUgb25QcmVzcz17KCkgPT4gcm91dGVyLnJlcGxhY2UoIi8oYXBwKS9lcnJhbmRzIiBhcyBuZXZlcil9IHN0eWxlPXtjb21tb24ucHJpbWFyeUJ1dHRvbn0+PFRleHQgc3R5bGU9e2NvbW1vbi5wcmltYXJ5QnV0dG9uVGV4dH0+TXkgZXJyYW5kczwvVGV4dD48L1ByZXNzYWJsZT4gOiBudWxsfQogICAgICA8L1Njcm9sbFZpZXc+CiAgICA8L1NhZmVBcmVhVmlldz4KICApOwp9Cg==', 'base64').toString('utf8'),
    'Create dedicated branded waiting, cancel and exhausted/retry screen',
  );
  addFile(
    'apps/mobile/app/(app)/errand/[id]/waiting.tsx',
    `import CustomerRunnerWaitingScreen from "@/components/CustomerRunnerWaitingScreen";\nexport default function ErrandWaitingRoute() { return <CustomerRunnerWaitingScreen />; }\n`,
    'Add waiting route for a submitted customer errand',
  );

  addFile(
    'apps/mobile/src/components/CustomerLiveTrackingScreen.tsx',
    Buffer.from('aW1wb3J0IHsgdXNlQ2FsbGJhY2ssIHVzZUVmZmVjdCwgdXNlTWVtbywgdXNlUmVmLCB1c2VTdGF0ZSB9IGZyb20gInJlYWN0IjsKaW1wb3J0IHsgQWN0aXZpdHlJbmRpY2F0b3IsIFByZXNzYWJsZSwgU2FmZUFyZWFWaWV3LCBTdGF0dXNCYXIsIFRleHQsIFZpZXcgfSBmcm9tICJyZWFjdC1uYXRpdmUiOwppbXBvcnQgTWFwVmlldywgeyBNYXJrZXIsIFBvbHlsaW5lLCBQUk9WSURFUl9HT09HTEUgfSBmcm9tICJyZWFjdC1uYXRpdmUtbWFwcyI7CmltcG9ydCB7IHJvdXRlciwgdXNlTG9jYWxTZWFyY2hQYXJhbXMgfSBmcm9tICJleHBvLXJvdXRlciI7CmltcG9ydCB7IElvbmljb25zIH0gZnJvbSAiQGV4cG8vdmVjdG9yLWljb25zIjsKaW1wb3J0IHsgYXBpUmVxdWVzdCwgZGlzcGF0Y2hHZXQsIGxvY2F0aW9uR2V0IH0gZnJvbSAiQC9hcGkiOwppbXBvcnQgeyB1c2VTYU1pVGhlbWUgfSBmcm9tICJAL3RoZW1lIjsKaW1wb3J0IHsgdXNlQ3VzdG9tZXJFcnJhbmRMaWZlY3ljbGUgfSBmcm9tICJAL2ZlYXR1cmVzL2VycmFuZHMvdXNlQ3VzdG9tZXJFcnJhbmRMaWZlY3ljbGUiOwoKdHlwZSBQb2ludCA9IHsgbGF0aXR1ZGU6IG51bWJlcjsgbG9uZ2l0dWRlOiBudW1iZXIgfTsKdHlwZSBFcnJhbmREYXRhID0gewogIGlkOiBzdHJpbmc7IHB1YmxpY19jb2RlOiBzdHJpbmc7IHN0YXR1czogc3RyaW5nOyBjYXRlZ29yeTogc3RyaW5nOyB0aXRsZTogc3RyaW5nOwogIHBpY2t1cF9sb2NhdGlvbj86IHN0cmluZyB8IG51bGw7IGRlc3RpbmF0aW9uX2xvY2F0aW9uPzogc3RyaW5nIHwgbnVsbDsKICBwaWNrdXBfbGF0aXR1ZGU/OiBzdHJpbmcgfCBudW1iZXIgfCBudWxsOyBwaWNrdXBfbG9uZ2l0dWRlPzogc3RyaW5nIHwgbnVtYmVyIHwgbnVsbDsKICBkZXN0aW5hdGlvbl9sYXRpdHVkZT86IHN0cmluZyB8IG51bWJlciB8IG51bGw7IGRlc3RpbmF0aW9uX2xvbmdpdHVkZT86IHN0cmluZyB8IG51bWJlciB8IG51bGw7Cn07CnR5cGUgRGV0YWlsUmVzcG9uc2UgPSB7IGVycmFuZDogRXJyYW5kRGF0YSB9Owp0eXBlIExpdmVMb2NhdGlvblJlc3BvbnNlID0geyBsb2NhdGlvbjogbnVsbCB8IHsgbGF0aXR1ZGU6IG51bWJlcjsgbG9uZ2l0dWRlOiBudW1iZXI7IGNhcHR1cmVkQXQ6IHN0cmluZzsgYWNjdXJhY3lNZXRlcnM6IG51bWJlciB8IG51bGw7IGhlYWRpbmdEZWdyZWVzOiBudW1iZXIgfCBudWxsOyBzcGVlZE1ldGVyc1BlclNlY29uZDogbnVtYmVyIHwgbnVsbCB9IH07CnR5cGUgUm91dGVSZXNwb25zZSA9IHsgcm91dGU6IHsgY29vcmRpbmF0ZXM6IFtudW1iZXIsIG51bWJlcl1bXTsgZGlzdGFuY2VLbT86IG51bWJlcjsgZHVyYXRpb25TZWNvbmRzPzogbnVtYmVyIH0gfTsKY29uc3QgYXNOdW1iZXIgPSAodmFsdWU6IHN0cmluZyB8IG51bWJlciB8IG51bGwgfCB1bmRlZmluZWQpID0+IHsgY29uc3QgbiA9IE51bWJlcih2YWx1ZSk7IHJldHVybiBOdW1iZXIuaXNGaW5pdGUobikgPyBuIDogbnVsbDsgfTsKCmV4cG9ydCBkZWZhdWx0IGZ1bmN0aW9uIEN1c3RvbWVyTGl2ZVRyYWNraW5nU2NyZWVuKCkgewogIGNvbnN0IHBhcmFtcyA9IHVzZUxvY2FsU2VhcmNoUGFyYW1zPHsgaWQ/OiBzdHJpbmcgfCBzdHJpbmdbXSB9PigpOwogIGNvbnN0IGlkID0gQXJyYXkuaXNBcnJheShwYXJhbXMuaWQpID8gcGFyYW1zLmlkWzBdIDogcGFyYW1zLmlkIHx8ICIiOwogIGNvbnN0IHsgY29sb3JzLCBjb21tb24sIHNwYWNpbmcsIGlzRGFyayB9ID0gdXNlU2FNaVRoZW1lKCk7CiAgY29uc3QgbGlmZWN5Y2xlID0gdXNlQ3VzdG9tZXJFcnJhbmRMaWZlY3ljbGUoeyBlcnJhbmRJZDogaWQsIHBvbGxpbmdJbnRlcnZhbDogNTAwMCB9KTsKICBjb25zdCBtYXBSZWYgPSB1c2VSZWY8TWFwVmlldyB8IG51bGw+KG51bGwpOwogIGNvbnN0IGZyYW1lZCA9IHVzZVJlZihmYWxzZSk7CiAgY29uc3QgW2VycmFuZCwgc2V0RXJyYW5kXSA9IHVzZVN0YXRlPEVycmFuZERhdGEgfCBudWxsPihudWxsKTsKICBjb25zdCBbcm91dGUsIHNldFJvdXRlXSA9IHVzZVN0YXRlPFBvaW50W10+KFtdKTsKICBjb25zdCBbcnVubmVyLCBzZXRSdW5uZXJdID0gdXNlU3RhdGU8UG9pbnQgfCBudWxsPihudWxsKTsKICBjb25zdCBbcnVubmVyQ2FwdHVyZWRBdCwgc2V0UnVubmVyQ2FwdHVyZWRBdF0gPSB1c2VTdGF0ZTxzdHJpbmcgfCBudWxsPihudWxsKTsKICBjb25zdCBbcm91dGVNZXRyaWNzLCBzZXRSb3V0ZU1ldHJpY3NdID0gdXNlU3RhdGU8eyBkaXN0YW5jZUttOiBudW1iZXIgfCBudWxsOyBkdXJhdGlvblNlY29uZHM6IG51bWJlciB8IG51bGwgfT4oeyBkaXN0YW5jZUttOiBudWxsLCBkdXJhdGlvblNlY29uZHM6IG51bGwgfSk7CiAgY29uc3QgW2xvYWRpbmcsIHNldExvYWRpbmddID0gdXNlU3RhdGUodHJ1ZSk7CiAgY29uc3QgW2xvY2F0aW9uTG9hZGluZywgc2V0TG9jYXRpb25Mb2FkaW5nXSA9IHVzZVN0YXRlKGZhbHNlKTsKICBjb25zdCBbZXJyb3IsIHNldEVycm9yXSA9IHVzZVN0YXRlKCIiKTsKCiAgY29uc3QgcGlja3VwID0gdXNlTWVtbzxQb2ludCB8IG51bGw+KCgpID0+IHsKICAgIGNvbnN0IGxhdGl0dWRlID0gYXNOdW1iZXIoZXJyYW5kPy5waWNrdXBfbGF0aXR1ZGUpOyBjb25zdCBsb25naXR1ZGUgPSBhc051bWJlcihlcnJhbmQ/LnBpY2t1cF9sb25naXR1ZGUpOwogICAgcmV0dXJuIGxhdGl0dWRlID09PSBudWxsIHx8IGxvbmdpdHVkZSA9PT0gbnVsbCA/IG51bGwgOiB7IGxhdGl0dWRlLCBsb25naXR1ZGUgfTsKICB9LCBbZXJyYW5kPy5waWNrdXBfbGF0aXR1ZGUsIGVycmFuZD8ucGlja3VwX2xvbmdpdHVkZV0pOwogIGNvbnN0IGRlc3RpbmF0aW9uID0gdXNlTWVtbzxQb2ludCB8IG51bGw+KCgpID0+IHsKICAgIGNvbnN0IGxhdGl0dWRlID0gYXNOdW1iZXIoZXJyYW5kPy5kZXN0aW5hdGlvbl9sYXRpdHVkZSk7IGNvbnN0IGxvbmdpdHVkZSA9IGFzTnVtYmVyKGVycmFuZD8uZGVzdGluYXRpb25fbG9uZ2l0dWRlKTsKICAgIHJldHVybiBsYXRpdHVkZSA9PT0gbnVsbCB8fCBsb25naXR1ZGUgPT09IG51bGwgPyBudWxsIDogeyBsYXRpdHVkZSwgbG9uZ2l0dWRlIH07CiAgfSwgW2VycmFuZD8uZGVzdGluYXRpb25fbGF0aXR1ZGUsIGVycmFuZD8uZGVzdGluYXRpb25fbG9uZ2l0dWRlXSk7CgogIGNvbnN0IGxvYWRFcnJhbmQgPSB1c2VDYWxsYmFjayhhc3luYyAoKSA9PiB7CiAgICBpZiAoIWlkKSByZXR1cm47CiAgICB0cnkgewogICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGRpc3BhdGNoR2V0PERldGFpbFJlc3BvbnNlPigiZXJyYW5kRGV0YWlsIiwgeyBpZCB9KTsKICAgICAgc2V0RXJyYW5kKHJlc3BvbnNlLmVycmFuZCk7CiAgICAgIHNldEVycm9yKCIiKTsKICAgIH0gY2F0Y2ggKGNhdXNlKSB7IHNldEVycm9yKGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZS5tZXNzYWdlIDogIkNvdWxkIG5vdCBsb2FkIHRoZSBkZWxpdmVyeSByb3V0ZS4iKTsgfQogICAgZmluYWxseSB7IHNldExvYWRpbmcoZmFsc2UpOyB9CiAgfSwgW2lkXSk7CgogIHVzZUVmZmVjdCgoKSA9PiB7IHZvaWQgbG9hZEVycmFuZCgpOyB9LCBbbG9hZEVycmFuZF0pOwogIHVzZUVmZmVjdCgoKSA9PiB7CiAgICBpZiAoIXBpY2t1cCB8fCAhZGVzdGluYXRpb24pIHsgc2V0Um91dGUoW10pOyByZXR1cm47IH0KICAgIGxldCBhY3RpdmUgPSB0cnVlOwogICAgbG9jYXRpb25HZXQ8Um91dGVSZXNwb25zZT4oeyBhY3Rpb246ICJyb3V0ZSIsIGZyb21MYXQ6IFN0cmluZyhwaWNrdXAubGF0aXR1ZGUpLCBmcm9tTG5nOiBTdHJpbmcocGlja3VwLmxvbmdpdHVkZSksIHRvTGF0OiBTdHJpbmcoZGVzdGluYXRpb24ubGF0aXR1ZGUpLCB0b0xuZzogU3RyaW5nKGRlc3RpbmF0aW9uLmxvbmdpdHVkZSkgfSkKICAgICAgLnRoZW4oKHJlc3BvbnNlKSA9PiB7CiAgICAgICAgaWYgKCFhY3RpdmUpIHJldHVybjsKICAgICAgICBjb25zdCBwb2ludHMgPSAocmVzcG9uc2Uucm91dGUuY29vcmRpbmF0ZXMgfHwgW10pLm1hcCgoW2xhdGl0dWRlLCBsb25naXR1ZGVdKSA9PiAoeyBsYXRpdHVkZSwgbG9uZ2l0dWRlIH0pKTsKICAgICAgICBzZXRSb3V0ZShwb2ludHMpOwogICAgICAgIHNldFJvdXRlTWV0cmljcyh7IGRpc3RhbmNlS206IHJlc3BvbnNlLnJvdXRlLmRpc3RhbmNlS20gPz8gbnVsbCwgZHVyYXRpb25TZWNvbmRzOiByZXNwb25zZS5yb3V0ZS5kdXJhdGlvblNlY29uZHMgPz8gbnVsbCB9KTsKICAgICAgfSkKICAgICAgLmNhdGNoKCgpID0+IHsgaWYgKGFjdGl2ZSkgeyBzZXRSb3V0ZShbXSk7IHNldFJvdXRlTWV0cmljcyh7IGRpc3RhbmNlS206IG51bGwsIGR1cmF0aW9uU2Vjb25kczogbnVsbCB9KTsgfSB9KTsKICAgIHJldHVybiAoKSA9PiB7IGFjdGl2ZSA9IGZhbHNlOyB9OwogIH0sIFtwaWNrdXA/LmxhdGl0dWRlLCBwaWNrdXA/LmxvbmdpdHVkZSwgZGVzdGluYXRpb24/LmxhdGl0dWRlLCBkZXN0aW5hdGlvbj8ubG9uZ2l0dWRlXSk7CgogIGNvbnN0IHJlZnJlc2hSdW5uZXJMb2NhdGlvbiA9IHVzZUNhbGxiYWNrKGFzeW5jICgpID0+IHsKICAgIGlmICghaWQgfHwgIVsiYWNjZXB0ZWQiLCAiaW5fcHJvZ3Jlc3MiLCAiY29tcGxldGlvbl9zdWJtaXR0ZWQiXS5pbmNsdWRlcyhsaWZlY3ljbGUuc3RhdHVzIHx8ICIiKSkgcmV0dXJuOwogICAgc2V0TG9jYXRpb25Mb2FkaW5nKHRydWUpOwogICAgdHJ5IHsKICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBhcGlSZXF1ZXN0PExpdmVMb2NhdGlvblJlc3BvbnNlPihgL2FwaS9jdXN0b21lci9lcnJhbmRzLyR7ZW5jb2RlVVJJQ29tcG9uZW50KGlkKX0vcnVubmVyLWxvY2F0aW9uYCk7CiAgICAgIGlmIChyZXNwb25zZS5sb2NhdGlvbikgewogICAgICAgIHNldFJ1bm5lcih7IGxhdGl0dWRlOiByZXNwb25zZS5sb2NhdGlvbi5sYXRpdHVkZSwgbG9uZ2l0dWRlOiByZXNwb25zZS5sb2NhdGlvbi5sb25naXR1ZGUgfSk7CiAgICAgICAgc2V0UnVubmVyQ2FwdHVyZWRBdChyZXNwb25zZS5sb2NhdGlvbi5jYXB0dXJlZEF0KTsKICAgICAgfSBlbHNlIHsKICAgICAgICBzZXRSdW5uZXIobnVsbCk7CiAgICAgICAgc2V0UnVubmVyQ2FwdHVyZWRBdChudWxsKTsKICAgICAgfQogICAgfSBjYXRjaCB7IC8qIHJldGFpbiBsYXN0IGtub3duIGZyZXNoIG1hcmtlcjsgZW5kcG9pbnQgZW5mb3JjZXMgZnJlc2huZXNzICovIH0KICAgIGZpbmFsbHkgeyBzZXRMb2NhdGlvbkxvYWRpbmcoZmFsc2UpOyB9CiAgfSwgW2lkLCBsaWZlY3ljbGUuc3RhdHVzXSk7CgogIHVzZUVmZmVjdCgoKSA9PiB7CiAgICBpZiAoIVsiYWNjZXB0ZWQiLCAiaW5fcHJvZ3Jlc3MiLCAiY29tcGxldGlvbl9zdWJtaXR0ZWQiXS5pbmNsdWRlcyhsaWZlY3ljbGUuc3RhdHVzIHx8ICIiKSkgcmV0dXJuOwogICAgdm9pZCByZWZyZXNoUnVubmVyTG9jYXRpb24oKTsKICAgIGNvbnN0IHRpbWVyID0gc2V0SW50ZXJ2YWwoKCkgPT4geyB2b2lkIHJlZnJlc2hSdW5uZXJMb2NhdGlvbigpOyB9LCA0MDAwKTsKICAgIHJldHVybiAoKSA9PiBjbGVhckludGVydmFsKHRpbWVyKTsKICB9LCBbcmVmcmVzaFJ1bm5lckxvY2F0aW9uLCBsaWZlY3ljbGUuc3RhdHVzXSk7CgogIHVzZUVmZmVjdCgoKSA9PiB7CiAgICBpZiAoIWxpZmVjeWNsZS5saWZlY3ljbGUgfHwgIWxpZmVjeWNsZS5zdGF0dXMpIHJldHVybjsKICAgIGlmIChbImNhbmNlbGxlZCIsICJkaXNwdXRlZCIsICJjb21wbGV0ZWQiXS5pbmNsdWRlcyhsaWZlY3ljbGUuc3RhdHVzKSkgewogICAgICByb3V0ZXIucmVwbGFjZSh7IHBhdGhuYW1lOiAiLyhhcHApL2VycmFuZC9baWRdIiwgcGFyYW1zOiB7IGlkLCBkZXRhaWxzOiAiMSIgfSB9IGFzIG5ldmVyKTsKICAgIH0KICB9LCBbaWQsIGxpZmVjeWNsZS5saWZlY3ljbGUsIGxpZmVjeWNsZS5zdGF0dXNdKTsKCiAgZnVuY3Rpb24gZnJhbWVSb3V0ZSgpIHsKICAgIGNvbnN0IHBvaW50cyA9IFsuLi4ocm91dGUubGVuZ3RoID8gcm91dGUgOiBbXSksIC4uLihwaWNrdXAgPyBbcGlja3VwXSA6IFtdKSwgLi4uKGRlc3RpbmF0aW9uID8gW2Rlc3RpbmF0aW9uXSA6IFtdKV07CiAgICBpZiAoIXBvaW50cy5sZW5ndGggfHwgIW1hcFJlZi5jdXJyZW50KSByZXR1cm47CiAgICBpZiAocG9pbnRzLmxlbmd0aCA9PT0gMSkgewogICAgICBtYXBSZWYuY3VycmVudC5hbmltYXRlVG9SZWdpb24oeyAuLi5wb2ludHNbMF0sIGxhdGl0dWRlRGVsdGE6IDAuMDIsIGxvbmdpdHVkZURlbHRhOiAwLjAyIH0sIDM1MCk7CiAgICAgIHJldHVybjsKICAgIH0KICAgIG1hcFJlZi5jdXJyZW50LmZpdFRvQ29vcmRpbmF0ZXMocG9pbnRzLCB7IGVkZ2VQYWRkaW5nOiB7IHRvcDogMTMwLCByaWdodDogNzAsIGJvdHRvbTogMjYwLCBsZWZ0OiA3MCB9LCBhbmltYXRlZDogdHJ1ZSB9KTsKICB9CiAgdXNlRWZmZWN0KCgpID0+IHsgaWYgKCFmcmFtZWQuY3VycmVudCAmJiByb3V0ZS5sZW5ndGggPiAxKSB7IGZyYW1lZC5jdXJyZW50ID0gdHJ1ZTsgZnJhbWVSb3V0ZSgpOyB9IH0sIFtyb3V0ZS5sZW5ndGhdKTsKCiAgY29uc3Qgc3RhZ2VUaXRsZSA9IGxpZmVjeWNsZS5ydW5uZXI/LmVycmFuZFN0YWdlID8gbGlmZWN5Y2xlLnJ1bm5lci5lcnJhbmRTdGFnZS5yZXBsYWNlQWxsKCJfIiwgIiAiKS5yZXBsYWNlKC9cXGJcXHcvZywgKGxldHRlcikgPT4gbGV0dGVyLnRvVXBwZXJDYXNlKCkpIDogIlJ1bm5lciBhY2NlcHRlZCI7CiAgY29uc3QgZGlzdGFuY2VUZXh0ID0gcm91dGVNZXRyaWNzLmRpc3RhbmNlS20gIT09IG51bGwgPyBgJHtyb3V0ZU1ldHJpY3MuZGlzdGFuY2VLbS50b0ZpeGVkKDEpfSBrbSByb3V0ZWAgOiAiUm91dGUgY29uZmlybWVkIjsKICBjb25zdCBldGFUZXh0ID0gcm91dGVNZXRyaWNzLmR1cmF0aW9uU2Vjb25kcyAhPT0gbnVsbCA/IGAgwrcgYWJvdXQgJHtNYXRoLm1heCgxLCBNYXRoLnJvdW5kKHJvdXRlTWV0cmljcy5kdXJhdGlvblNlY29uZHMgLyA2MCkpfSBtaW5gIDogIiI7CiAgY29uc3QgbWFwU3R5bGU6IGFueVtdID0gaXNEYXJrID8gWwogICAgeyBlbGVtZW50VHlwZTogImdlb21ldHJ5Iiwgc3R5bGVyczogW3sgY29sb3I6ICIjMTgyODNCIiB9XSB9LAogICAgeyBlbGVtZW50VHlwZTogImxhYmVscy50ZXh0LmZpbGwiLCBzdHlsZXJzOiBbeyBjb2xvcjogIiNBOUI4Q0MiIH1dIH0sCiAgICB7IGVsZW1lbnRUeXBlOiAibGFiZWxzLnRleHQuc3Ryb2tlIiwgc3R5bGVyczogW3sgY29sb3I6ICIjMTgyODNCIiB9XSB9LAogICAgeyBmZWF0dXJlVHlwZTogInJvYWQiLCBlbGVtZW50VHlwZTogImdlb21ldHJ5Iiwgc3R5bGVyczogW3sgY29sb3I6ICIjMzA0NDVEIiB9XSB9LAogICAgeyBmZWF0dXJlVHlwZTogIndhdGVyIiwgZWxlbWVudFR5cGU6ICJnZW9tZXRyeSIsIHN0eWxlcnM6IFt7IGNvbG9yOiAiIzBCMTcyOCIgfV0gfSwKICBdIDogWwogICAgeyBlbGVtZW50VHlwZTogImdlb21ldHJ5Iiwgc3R5bGVyczogW3sgY29sb3I6ICIjRjFGNUZBIiB9XSB9LAogICAgeyBlbGVtZW50VHlwZTogImxhYmVscy50ZXh0LmZpbGwiLCBzdHlsZXJzOiBbeyBjb2xvcjogIiM1MzY1N0IiIH1dIH0sCiAgICB7IGZlYXR1cmVUeXBlOiAicm9hZCIsIGVsZW1lbnRUeXBlOiAiZ2VvbWV0cnkiLCBzdHlsZXJzOiBbeyBjb2xvcjogIiNGRkZGRkYiIH1dIH0sCiAgICB7IGZlYXR1cmVUeXBlOiAid2F0ZXIiLCBlbGVtZW50VHlwZTogImdlb21ldHJ5Iiwgc3R5bGVyczogW3sgY29sb3I6ICIjRERFQUY3IiB9XSB9LAogIF07CgogIGlmIChsb2FkaW5nICYmICFlcnJhbmQpIHJldHVybiA8U2FmZUFyZWFWaWV3IHN0eWxlPXtjb21tb24uc2NyZWVufT48QWN0aXZpdHlJbmRpY2F0b3Igc3R5bGU9e3sgZmxleDogMSB9fSBjb2xvcj17Y29sb3JzLmJsdWV9IC8+PC9TYWZlQXJlYVZpZXc+OwogIGlmICghZXJyYW5kKSByZXR1cm4gPFNhZmVBcmVhVmlldyBzdHlsZT17Y29tbW9uLnNjcmVlbn0+PFRleHQgc3R5bGU9e2NvbW1vbi5lcnJvcn0+e2Vycm9yIHx8ICJEZWxpdmVyeSBkZXRhaWxzIGFyZSB1bmF2YWlsYWJsZS4ifTwvVGV4dD48L1NhZmVBcmVhVmlldz47CgogIHJldHVybiAoCiAgICA8U2FmZUFyZWFWaWV3IHN0eWxlPXtbY29tbW9uLnNjcmVlbiwgeyBiYWNrZ3JvdW5kQ29sb3I6IGNvbG9ycy5wYXBlciB9XX0+CiAgICAgIDxTdGF0dXNCYXIgYmFyU3R5bGU9e2lzRGFyayA/ICJsaWdodC1jb250ZW50IiA6ICJkYXJrLWNvbnRlbnQifSAvPgogICAgICA8VmlldyBzdHlsZT17eyBmbGV4OiAxIH19PgogICAgICAgIDxNYXBWaWV3CiAgICAgICAgICByZWY9e21hcFJlZn0KICAgICAgICAgIHByb3ZpZGVyPXtQUk9WSURFUl9HT09HTEV9CiAgICAgICAgICBzdHlsZT17eyBmbGV4OiAxIH19CiAgICAgICAgICBpbml0aWFsUmVnaW9uPXt7IGxhdGl0dWRlOiBwaWNrdXA/LmxhdGl0dWRlID8/IC0xLjI4NjM4OSwgbG9uZ2l0dWRlOiBwaWNrdXA/LmxvbmdpdHVkZSA/PyAzNi44MTcyMjMsIGxhdGl0dWRlRGVsdGE6IDAuMDQsIGxvbmdpdHVkZURlbHRhOiAwLjA0IH19CiAgICAgICAgICBjdXN0b21NYXBTdHlsZT17bWFwU3R5bGV9CiAgICAgICAgICBtYXBUeXBlPSJzdGFuZGFyZCIKICAgICAgICAgIHJvdGF0ZUVuYWJsZWQKICAgICAgICAgIHBpdGNoRW5hYmxlZD17ZmFsc2V9CiAgICAgICAgICB6b29tRW5hYmxlZAogICAgICAgICAgc2Nyb2xsRW5hYmxlZAogICAgICAgICAgbG9hZGluZ0VuYWJsZWQKICAgICAgICAgIHNob3dzQ29tcGFzcz17ZmFsc2V9CiAgICAgICAgICBzaG93c015TG9jYXRpb25CdXR0b249e2ZhbHNlfQogICAgICAgICAgdG9vbGJhckVuYWJsZWQ9e2ZhbHNlfQogICAgICAgICAgb25NYXBSZWFkeT17KCkgPT4geyBpZiAocm91dGUubGVuZ3RoID4gMSkgeyBmcmFtZWQuY3VycmVudCA9IHRydWU7IGZyYW1lUm91dGUoKTsgfSB9fQogICAgICAgID4KICAgICAgICAgIHtwaWNrdXAgPyA8TWFya2VyIGNvb3JkaW5hdGU9e3BpY2t1cH0gdGl0bGU9IlBpY2t1cCIgZGVzY3JpcHRpb249e2VycmFuZC5waWNrdXBfbG9jYXRpb24gfHwgIlBpY2t1cCBsb2NhdGlvbiJ9IHBpbkNvbG9yPXtjb2xvcnMuYmx1ZX0gLz4gOiBudWxsfQogICAgICAgICAge2Rlc3RpbmF0aW9uID8gPE1hcmtlciBjb29yZGluYXRlPXtkZXN0aW5hdGlvbn0gdGl0bGU9IkRlc3RpbmF0aW9uIiBkZXNjcmlwdGlvbj17ZXJyYW5kLmRlc3RpbmF0aW9uX2xvY2F0aW9uIHx8ICJEcm9wLW9mZiBsb2NhdGlvbiJ9IHBpbkNvbG9yPXtjb2xvcnMuYW1iZXJ9IC8+IDogbnVsbH0KICAgICAgICAgIHtydW5uZXIgPyA8TWFya2VyIGNvb3JkaW5hdGU9e3J1bm5lcn0gdGl0bGU9e2xpZmVjeWNsZS5ydW5uZXI/LmZ1bGxOYW1lIHx8ICJTYU1pIFJ1bm5lciJ9IGRlc2NyaXB0aW9uPSJMaXZlIFJ1bm5lciBsb2NhdGlvbiIgcGluQ29sb3I9e2NvbG9ycy5ncmVlbn0gLz4gOiBudWxsfQogICAgICAgICAge3JvdXRlLmxlbmd0aCA+IDEgPyA8UG9seWxpbmUgY29vcmRpbmF0ZXM9e3JvdXRlfSBzdHJva2VDb2xvcj17Y29sb3JzLmJsdWV9IHN0cm9rZVdpZHRoPXs1fSBsaW5lQ2FwPSJyb3VuZCIgbGluZUpvaW49InJvdW5kIiAvPiA6IG51bGx9CiAgICAgICAgPC9NYXBWaWV3PgoKICAgICAgICA8UHJlc3NhYmxlIG9uUHJlc3M9eygpID0+IHJvdXRlci5yZXBsYWNlKHsgcGF0aG5hbWU6ICIvKGFwcCkvZXJyYW5kL1tpZF0iLCBwYXJhbXM6IHsgaWQsIGRldGFpbHM6ICIxIiB9IH0gYXMgbmV2ZXIpfSBzdHlsZT17eyBwb3NpdGlvbjogImFic29sdXRlIiwgdG9wOiBzcGFjaW5nLm1kLCBsZWZ0OiBzcGFjaW5nLm1kLCB3aWR0aDogNDYsIGhlaWdodDogNDYsIGJvcmRlclJhZGl1czogMjMsIGFsaWduSXRlbXM6ICJjZW50ZXIiLCBqdXN0aWZ5Q29udGVudDogImNlbnRlciIsIGJhY2tncm91bmRDb2xvcjogY29sb3JzLnN1cmZhY2VFbGV2YXRlZCwgYm9yZGVyV2lkdGg6IDEsIGJvcmRlckNvbG9yOiBjb2xvcnMuYm9yZGVyIH19PgogICAgICAgICAgPElvbmljb25zIG5hbWU9ImFycm93LWJhY2siIHNpemU9ezIxfSBjb2xvcj17Y29sb3JzLnRleHR9IC8+CiAgICAgICAgPC9QcmVzc2FibGU+CiAgICAgICAgPFByZXNzYWJsZSBvblByZXNzPXtmcmFtZVJvdXRlfSBzdHlsZT17eyBwb3NpdGlvbjogImFic29sdXRlIiwgcmlnaHQ6IHNwYWNpbmcubWQsIGJvdHRvbTogMjYwLCB3aWR0aDogNDYsIGhlaWdodDogNDYsIGJvcmRlclJhZGl1czogMjMsIGFsaWduSXRlbXM6ICJjZW50ZXIiLCBqdXN0aWZ5Q29udGVudDogImNlbnRlciIsIGJhY2tncm91bmRDb2xvcjogY29sb3JzLnN1cmZhY2VFbGV2YXRlZCwgYm9yZGVyV2lkdGg6IDEsIGJvcmRlckNvbG9yOiBjb2xvcnMuYm9yZGVyIH19PgogICAgICAgICAgPElvbmljb25zIG5hbWU9ImxvY2F0ZS1vdXRsaW5lIiBzaXplPXsyMX0gY29sb3I9e2NvbG9ycy5ibHVlfSAvPgogICAgICAgIDwvUHJlc3NhYmxlPgoKICAgICAgICA8VmlldyBzdHlsZT17eyBwb3NpdGlvbjogImFic29sdXRlIiwgbGVmdDogc3BhY2luZy5tZCwgcmlnaHQ6IHNwYWNpbmcubWQsIGJvdHRvbTogc3BhY2luZy5tZCwgYmFja2dyb3VuZENvbG9yOiBjb2xvcnMuc3VyZmFjZUVsZXZhdGVkLCBib3JkZXJSYWRpdXM6IDI0LCBwYWRkaW5nOiBzcGFjaW5nLmxnLCBib3JkZXJXaWR0aDogMSwgYm9yZGVyQ29sb3I6IGNvbG9ycy5ib3JkZXIsIGdhcDogc3BhY2luZy5tZCwgc2hhZG93Q29sb3I6ICIjMDAwMDAwIiwgc2hhZG93T3BhY2l0eTogMC4xMiwgc2hhZG93UmFkaXVzOiAxNCwgZWxldmF0aW9uOiA4IH19PgogICAgICAgICAgPFZpZXcgc3R5bGU9e3sgZmxleERpcmVjdGlvbjogInJvdyIsIGFsaWduSXRlbXM6ICJjZW50ZXIiLCBnYXA6IHNwYWNpbmcuc20gfX0+CiAgICAgICAgICAgIDxWaWV3IHN0eWxlPXt7IHdpZHRoOiA0NCwgaGVpZ2h0OiA0NCwgYm9yZGVyUmFkaXVzOiAxNSwgYmFja2dyb3VuZENvbG9yOiAiIzAwMDUzNSIsIGFsaWduSXRlbXM6ICJjZW50ZXIiLCBqdXN0aWZ5Q29udGVudDogImNlbnRlciIgfX0+PFRleHQgc3R5bGU9e3sgY29sb3I6ICIjRkZGRkZGIiwgZm9udFdlaWdodDogIjkwMCIgfX0+U2FNaTwvVGV4dD48L1ZpZXc+CiAgICAgICAgICAgIDxWaWV3IHN0eWxlPXt7IGZsZXg6IDEsIGdhcDogMiB9fT48VGV4dCBzdHlsZT17Y29tbW9uLmV5ZWJyb3d9PkxJVkUgVFJBQ0tJTkc8L1RleHQ+PFRleHQgc3R5bGU9e3sgY29sb3I6IGNvbG9ycy50ZXh0LCBmb250U2l6ZTogMTYsIGZvbnRXZWlnaHQ6ICI5MDAiIH19PntsaWZlY3ljbGUucnVubmVyPy5mdWxsTmFtZSB8fCAiWW91ciBSdW5uZXIifTwvVGV4dD48L1ZpZXc+CiAgICAgICAgICAgIDxWaWV3IHN0eWxlPXtbY29tbW9uLnBpbGwsIHsgYmFja2dyb3VuZENvbG9yOiBjb2xvcnMuc3VjY2Vzc1NvZnQgfV19PjxUZXh0IHN0eWxlPXt7IGNvbG9yOiBjb2xvcnMuc3VjY2VzcywgZm9udFNpemU6IDExLCBmb250V2VpZ2h0OiAiOTAwIiB9fT5BQ0NFUFRFRDwvVGV4dD48L1ZpZXc+CiAgICAgICAgICA8L1ZpZXc+CiAgICAgICAgICA8VGV4dCBzdHlsZT17eyBjb2xvcjogY29sb3JzLnRleHQsIGZvbnRTaXplOiAxNSwgZm9udFdlaWdodDogIjgwMCIgfX0+e3N0YWdlVGl0bGV9PC9UZXh0PgogICAgICAgICAgPFRleHQgc3R5bGU9e2NvbW1vbi5zdWJ0aXRsZX0+e2Rpc3RhbmNlVGV4dH17ZXRhVGV4dH08L1RleHQ+CiAgICAgICAgICA8VmlldyBzdHlsZT17eyBmbGV4RGlyZWN0aW9uOiAicm93IiwgZ2FwOiBzcGFjaW5nLnNtIH19PgogICAgICAgICAgICA8UHJlc3NhYmxlIG9uUHJlc3M9eygpID0+IHJvdXRlci5wdXNoKHsgcGF0aG5hbWU6ICIvKGFwcCkvYWNjb3VudC9zdXBwb3J0IiwgcGFyYW1zOiB7IGVycmFuZElkOiBpZCB9IH0gYXMgbmV2ZXIpfSBzdHlsZT17W2NvbW1vbi5zZWNvbmRhcnlCdXR0b24sIHsgZmxleDogMSB9XX0+PFRleHQgc3R5bGU9e2NvbW1vbi5zZWNvbmRhcnlCdXR0b25UZXh0fT5HZXQgc3VwcG9ydDwvVGV4dD48L1ByZXNzYWJsZT4KICAgICAgICAgICAgPFByZXNzYWJsZSBvblByZXNzPXsoKSA9PiByb3V0ZXIucmVwbGFjZSh7IHBhdGhuYW1lOiAiLyhhcHApL2VycmFuZC9baWRdIiwgcGFyYW1zOiB7IGlkLCBkZXRhaWxzOiAiMSIgfSB9IGFzIG5ldmVyKX0gc3R5bGU9e1tjb21tb24ucHJpbWFyeUJ1dHRvbiwgeyBmbGV4OiAxIH1dfT48VGV4dCBzdHlsZT17Y29tbW9uLnByaW1hcnlCdXR0b25UZXh0fT5FcnJhbmQgZGV0YWlsczwvVGV4dD48L1ByZXNzYWJsZT4KICAgICAgICAgIDwvVmlldz4KICAgICAgICAgIHtydW5uZXJDYXB0dXJlZEF0ID8gPFRleHQgc3R5bGU9e3sgY29sb3I6IGNvbG9ycy50ZXh0TXV0ZWQsIGZvbnRTaXplOiAxMCwgdGV4dEFsaWduOiAiY2VudGVyIiB9fT5SdW5uZXIgbG9jYXRpb24gdXBkYXRlZCB7bmV3IERhdGUocnVubmVyQ2FwdHVyZWRBdCkudG9Mb2NhbGVUaW1lU3RyaW5nKCl9PC9UZXh0PiA6IDxUZXh0IHN0eWxlPXt7IGNvbG9yOiBjb2xvcnMudGV4dE11dGVkLCBmb250U2l6ZTogMTAsIHRleHRBbGlnbjogImNlbnRlciIgfX0+e2xvY2F0aW9uTG9hZGluZyA/ICJVcGRhdGluZyBSdW5uZXIgbG9jYXRpb27igKYiIDogIldhaXRpbmcgZm9yIHRoZSBuZXh0IGZyZXNoIFJ1bm5lciBsb2NhdGlvbiJ9PC9UZXh0Pn0KICAgICAgICAgIHtlcnJvciA/IDxUZXh0IHN0eWxlPXtjb21tb24uZXJyb3J9PntlcnJvcn08L1RleHQ+IDogbnVsbH0KICAgICAgICA8L1ZpZXc+CiAgICAgIDwvVmlldz4KICAgIDwvU2FmZUFyZWFWaWV3PgogICk7Cn0K', 'base64').toString('utf8'),
    'Add full-screen interactive Google Map live tracking view with fresh Runner location polling',
  );
  addFile(
    'apps/mobile/app/(app)/errand/[id]/tracking.tsx',
    `import CustomerLiveTrackingScreen from "@/components/CustomerLiveTrackingScreen";\nexport default function ErrandTrackingRoute() { return <CustomerLiveTrackingScreen />; }\n`,
    'Add active Runner live-tracking route',
  );

  // -----------------------------------------------------------------------
  // Errand detail: active automatic pickup deliveries open Live Tracking;
  // details remain explicitly accessible from the tracking screen.
  // -----------------------------------------------------------------------
  const detailScreen = 'apps/mobile/app/(app)/errand/[id].tsx';
  replaceOnce(detailScreen,
    '  const params = useLocalSearchParams<{\n    id?: string | string[];\n  }>();',
    '  const params = useLocalSearchParams<{\n    id?: string | string[];\n    details?: string;\n  }>();',
    'Add explicit details-mode route parameter');
  replaceOnce(detailScreen,
    '  const isCustomer =\n    user?.role === "customer" &&\n    user.id === errand?.customer_id;',
    '  const isCustomer =\n    user?.role === "customer" &&\n    user.id === errand?.customer_id;\n\n  useEffect(() => {\n    if (\n      params.details === "1" ||\n      !isCustomer ||\n      errand?.category !== "pickup_delivery" ||\n      !["accepted", "in_progress", "completion_submitted"].includes(customerLifecycle.status || "") ||\n      !customerLifecycle.runner\n    ) return;\n    router.replace({ pathname: "/(app)/errand/[id]/tracking", params: { id } } as never);\n  }, [params.details, isCustomer, errand?.category, customerLifecycle.status, customerLifecycle.runner, id]);',
    'Redirect accepted automatic pickup deliveries to full-screen Live Tracking');

  // -----------------------------------------------------------------------
  // New backend endpoint requires ownership and server deadline checks.
  // The customer status remains requested until the existing integration
  // projects Runner acceptance; no client-side timer can promote it.
  // -----------------------------------------------------------------------

  // Preflight completed. Only now write source files.
  writeAll();
} catch (error) {
  console.error('\nUPDATE SCRIPT STOPPED — no repository files were written.');
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
