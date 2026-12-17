export type PickupDeliveryRouteUpdate = {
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
