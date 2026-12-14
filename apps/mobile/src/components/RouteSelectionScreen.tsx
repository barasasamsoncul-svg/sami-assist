import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveLocation } from "@/hooks/useLiveLocation";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from "react-native";
import MapView, {
  PROVIDER_GOOGLE,
  type Region,
} from "react-native-maps";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { dispatchGet, locationGet } from "@/api";
import { useSaMiTheme } from "@/theme";

type RouteMode = "send" | "receive";
type LocationSlot = "pickup" | "delivery";

type GeoPoint = {
  lat: number;
  lng: number;
};

type RoutePlace = {
  label: string;
  subtitle: string;
  fullAddress: string;
  point: GeoPoint;
  placeId?: string;
};

type PlaceSuggestion = {
  id: string;
  placeId?: string;
  label: string;
  subtitle: string;
  fullAddress: string;
};

type ErrandHistoryItem = {
  pickup_location?: string | null;
  pickup_latitude?: string | number | null;
  pickup_longitude?: string | number | null;
  destination_location?: string | null;
  destination_latitude?: string | number | null;
  destination_longitude?: string | number | null;
};

const NAVY = "#000535";

/**
 * Next screen after both locations are set.
 * Swap for the actual route once the errand-confirm screen is mounted.
 */
const NEXT_ROUTE = "/(app)/errand/confirm";

const NAIROBI_REGION: Region = {
  latitude: -1.286389,
  longitude: 36.817223,
  latitudeDelta: 0.025,
  longitudeDelta: 0.025,
};

const LIGHT_MAP_STYLE: any[] = [
  { elementType: "geometry", stylers: [{ color: "#F1F5FA" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#53657B" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#F1F5FA" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#FFFFFF" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#D9E2EF" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#DDEAF7" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#E4EEE7" }] },
];

const DARK_MAP_STYLE: any[] = [
  { elementType: "geometry", stylers: [{ color: "#18283B" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#A9B8CC" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#18283B" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#30445D" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#24374D" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0B1728" }] },
  { featureType: "poi", elementType: "labels.text.fill", stylers: [{ color: "#91A3B8" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
];

function createPlacesSessionToken() {
  return (
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 12)
  ).slice(0, 36);
}

function isValidPoint(point: GeoPoint | null | undefined): boolean {
  return Boolean(
    point &&
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lng) &&
      point.lat >= -90 &&
      point.lat <= 90 &&
      point.lng >= -180 &&
      point.lng <= 180,
  );
}

function samePoint(a: GeoPoint, b: GeoPoint) {
  return (
    Math.abs(a.lat - b.lat) < 0.0005 &&
    Math.abs(a.lng - b.lng) < 0.0005
  );
}

function nearlySamePoint(a: GeoPoint, b: GeoPoint) {
  return (
    Math.abs(a.lat - b.lat) < 0.00002 &&
    Math.abs(a.lng - b.lng) < 0.00002
  );
}

function toRegion(point: GeoPoint): Region {
  return {
    latitude: point.lat,
    longitude: point.lng,
    latitudeDelta: 0.012,
    longitudeDelta: 0.012,
  };
}

function pointFromRegion(region: Region): GeoPoint {
  return { lat: region.latitude, lng: region.longitude };
}

function isReadableAddress(value: string | null | undefined) {
  const address = value?.trim();
  if (!address) return false;

  const normalized = address.toLowerCase();
  const placeholders = [
    "current location",
    "finding current location",
    "finding address",
    "identifying location",
    "identifying place",
    "pickup location",
    "drop-off location",
    "drop off location",
    "selected location",
  ];
  return !placeholders.includes(normalized);
}

function routePlaceFromAddress(
  address: string,
  point: GeoPoint,
  fallbackLabel: string,
): RoutePlace {
  const fullAddress = address.trim();
  const parts = fullAddress.split(",").map((p) => p.trim()).filter(Boolean);

  return {
    label: parts[0] || fallbackLabel,
    subtitle: parts.slice(1, 4).join(", "),
    fullAddress: fullAddress || fallbackLabel,
    point,
  };
}

function pointFromPosition(position: Location.LocationObject): GeoPoint {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
  };
}

function formatPoint(point: GeoPoint) {
  return {
    lat: point.lat.toFixed(7),
    lng: point.lng.toFixed(7),
  };
}

export default function RouteSelectionScreen({
  mode,
}: {
  mode: RouteMode;
}) {
  const { colors, common, showOverlay, isDark } = useSaMiTheme();
 const [screenActive, setScreenActive] = useState(true);
 const liveLocation = useLiveLocation(screenActive);
  const [pickup, setPickup] = useState<RoutePlace | null>(null);
  const [delivery, setDelivery] = useState<RoutePlace | null>(null);

  const initialLocationSlot: LocationSlot = mode === "send" ? "pickup" : "delivery";

  const [editing, setEditing] = useState<LocationSlot>(
    mode === "send" ? "delivery" : "pickup",
  );
  const [focusedSlot, setFocusedSlot] = useState<LocationSlot | null>(null);
  const [devicePoint, setDevicePoint] = useState<GeoPoint | null>(null);
  const [history, setHistory] = useState<ErrandHistoryItem[]>([]);

  const [searchText, setSearchText] = useState("");
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState("");
  const [locationError, setLocationError] = useState("");

  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const [mapRegion, setMapRegion] = useState<Region>(NAIROBI_REGION);
  const [mapSelectedPlace, setMapSelectedPlace] = useState<RoutePlace | null>(null);
  const [mapAddressText, setMapAddressText] = useState("");
  const [mapAddressFocused, setMapAddressFocused] = useState(false);
  const [mapAddressLoading, setMapAddressLoading] = useState(false);
  const [mapLoading, setMapLoading] = useState(false);
  const [reverseLoading, setReverseLoading] = useState(false);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const mapBottomSheetRef = useRef<ScrollViewInstance>(null);
  const mapRef = useRef<MapView | null>(null);

  const routeCardY = useRef(0);
  const pickupRowY = useRef(0);
  const deliveryRowY = useRef(0);

  const searchSequence = useRef(0);
  const mapAddressSequence = useRef(0);

  const searchBiasPoint = useRef<GeoPoint | null>(null);
  const lastMapHandledPoint = useRef<GeoPoint | null>(null);

  const manuallySelected = useRef<Record<LocationSlot, boolean>>({
    pickup: false,
    delivery: false,
  });

  const mapAddressEdited = useRef(false);

  const sessionTokens = useRef({
    pickup: createPlacesSessionToken(),
    delivery: createPlacesSessionToken(),
  });

  // Guards against pushing the next screen twice. Reset whenever this
  // screen regains focus so a "back → edit → re-commit" cycle navigates
  // once per commit.
  const hasNavigated = useRef(false);

useFocusEffect(
  useCallback(() => {
    hasNavigated.current = false;
    setScreenActive(true);

    return () => {
      setScreenActive(false);
    };
  }, []),
);


  const editingLabel = editing === "pickup" ? "Pickup" : "Drop-off";

  const recentPlaces = useMemo(() => {
    const places: RoutePlace[] = [];
    const seen = new Set<string>();

    function addPlace(
      labelValue: string | null | undefined,
      latValue: string | number | null | undefined,
      lngValue: string | number | null | undefined,
    ) {
      const label = labelValue?.trim() || "";
      const lat = Number(latValue);
      const lng = Number(lngValue);
      const point = { lat, lng };

      if (!label || !isValidPoint(point)) return;

      const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
      if (seen.has(key)) return;
      seen.add(key);

      places.push({ label, subtitle: "", fullAddress: label, point });
    }

    for (const errand of history) {
      addPlace(errand.pickup_location, errand.pickup_latitude, errand.pickup_longitude);
      addPlace(
        errand.destination_location,
        errand.destination_latitude,
        errand.destination_longitude,
      );
    }

    return places.slice(0, 8);
  }, [history]);

  /* -------------------------------------------------------
     SHARED LOCATION HELPERS
  ------------------------------------------------------- */

  function setSlotPlace(
    slot: LocationSlot,
    updater: (current: RoutePlace | null) => RoutePlace | null,
  ) {
    if (slot === "pickup") setPickup(updater);
    else setDelivery(updater);
  }

  function getSlotPlace(slot: LocationSlot): RoutePlace | null {
    return slot === "pickup" ? pickup : delivery;
  }

  /**
   * Navigate to the next step with the committed route.
   * Called only from explicit commits (suggestion select, recent tap,
   * map confirm, swap) and never from auto-fill or background refresh.
   */
  function navigateToNext(
  pickupPlace: RoutePlace,
  deliveryPlace: RoutePlace,
) {
  const liveSlot = manuallySelected.current[initialLocationSlot]
    ? null
    : initialLocationSlot;

  const latestPoint = liveSlot ? devicePoint : null;

  const finalPickup =
    liveSlot === "pickup" && latestPoint
      ? { ...pickupPlace, point: latestPoint }
      : pickupPlace;

  const finalDelivery =
    liveSlot === "delivery" && latestPoint
      ? { ...deliveryPlace, point: latestPoint }
      : deliveryPlace;

  const p = formatPoint(finalPickup.point);
  const d = formatPoint(finalDelivery.point);

  router.push({
    pathname:
      mode === "send"
        ? "/(app)/services/pickup-send"
        : "/(app)/services/pickup-receive",
    params: {
      pickupLat: p.lat,
      pickupLng: p.lng,
      pickupLabel: finalPickup.fullAddress || finalPickup.label,
      pickupPlaceId: finalPickup.placeId || "",

      deliveryLat: d.lat,
      deliveryLng: d.lng,
      deliveryLabel: finalDelivery.fullAddress || finalDelivery.label,
      deliveryPlaceId: finalDelivery.placeId || "",

      currentLocationSlot:
        liveSlot === "pickup"
          ? "pickup"
          : liveSlot === "delivery"
            ? "destination"
            : "",
    },
  } as never);
}
  /* -------------------------------------------------------
     GLOBAL ERROR OVERLAY
  ------------------------------------------------------- */

  useEffect(() => {
    const message = locationError.trim();
    if (!message) return;

    showOverlay({
      type: "error",
      title: "Location issue",
      message,
      showState: true,
    });

    setLocationError("");
  }, [locationError, showOverlay]);

  /* -------------------------------------------------------
     KEYBOARD HANDLING
  ------------------------------------------------------- */

  useEffect(() => {
    const showSubscription = Keyboard.addListener("keyboardDidShow", () => {
      if (mapPickerOpen) {
        if (mapAddressFocused) {
          requestAnimationFrame(() => {
            mapBottomSheetRef.current?.scrollTo({ y: 0, animated: true });
          });
        }
        return;
      }

      if (focusedSlot) {
        const rowY =
          focusedSlot === "pickup" ? pickupRowY.current : deliveryRowY.current;
        const absoluteY = routeCardY.current + rowY;
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({
            y: Math.max(0, absoluteY - 18),
            animated: true,
          });
        });
      }
    });

    const hideSubscription = Keyboard.addListener("keyboardDidHide", () => {
      if (mapPickerOpen) setMapAddressFocused(false);
      else setFocusedSlot(null);
    });

    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [focusedSlot, mapPickerOpen, mapAddressFocused]);

  /* -------------------------------------------------------
     CURRENT LOCATION PREFILL
  ------------------------------------------------------- */

useEffect(() => {
  if (!liveLocation.point) return;

  setDevicePoint(liveLocation.point);
  searchBiasPoint.current = liveLocation.point;
}, [liveLocation.point]);

useEffect(() => {
  const current = liveLocation.snapshot;

  if (!current) return;

  const resolved = routePlaceFromAddress(
    current.label,
    current.point,
    current.label,
  );

  setSlotPlace(initialLocationSlot, (existing) => {
    if (manuallySelected.current[initialLocationSlot]) {
      return existing;
    }

    return resolved;
  });
}, [liveLocation.snapshot, initialLocationSlot]);

useEffect(() => {
  if (liveLocation.error) {
    setLocationError(liveLocation.error);
  }
}, [liveLocation.error]);
  /* -------------------------------------------------------
     CUSTOMER ERRAND HISTORY
  ------------------------------------------------------- */

  useEffect(() => {
    let active = true;
    dispatchGet<{ errands: ErrandHistoryItem[] }>("errands")
      .then((result) => {
        if (active) setHistory(result.errands || []);
      })
      .catch(() => {
        if (active) setHistory([]);
      });

    return () => {
      active = false;
    };
  }, []);

  /* -------------------------------------------------------
     INPUT FOCUS AND SEARCH HANDLERS
  ------------------------------------------------------- */

  function focusLocationInput(slot: LocationSlot) {
    const selectedPlace = getSlotPlace(slot);

    if (editing !== slot || focusedSlot !== slot) {
      setEditing(slot);
      setFocusedSlot(slot);
      const seedQuery = selectedPlace
  ? [selectedPlace.label, selectedPlace.subtitle]
      .filter(Boolean)
      .join(", ")
  : "";

setSearchText(seedQuery);
setSearchEnabled(seedQuery.trim().length >= 3);
      setSuggestions([]);
      setResolvingId("");
      setLocationError("");
      sessionTokens.current[slot] = createPlacesSessionToken();
      searchBiasPoint.current = devicePoint;
    }

    const rowY = slot === "pickup" ? pickupRowY.current : deliveryRowY.current;
    const absoluteY = routeCardY.current + rowY;

    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({
        y: Math.max(0, absoluteY - 18),
        animated: true,
      });
    });
  }

  function handleMainSearchChange(value: string) {
    searchBiasPoint.current = devicePoint;
    setSearchText(value);
    setSearchEnabled(true);
    setSuggestions([]);
    setLocationError("");
  }

  function handleMapAddressChange(value: string) {
    mapAddressEdited.current = true;
    searchBiasPoint.current = pointFromRegion(mapRegion);
    setMapAddressText(value);
    setSearchText(value);
    setSearchEnabled(true);
    setMapSelectedPlace(null);
    setSuggestions([]);
    setLocationError("");
  }

  function clearLocationField(slot: LocationSlot) {
    manuallySelected.current[slot] = false;
    setSlotPlace(slot, () => null);
    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setLocationError("");
    setFocusedSlot(null);
    Keyboard.dismiss();
  }

  /* -------------------------------------------------------
     GOOGLE PLACES AUTOCOMPLETE
  ------------------------------------------------------- */

  useEffect(() => {
    const query = searchText.trim();
    const sequence = ++searchSequence.current;
    let active = true;

if (!searchEnabled || query.length < 3) {
  setSuggestions([]);
  setSearchLoading(false);
  return;
}

setSearchLoading(true);

const timeout = setTimeout(async () => {
  try {
        const token = sessionTokens.current[editing];
        const biasPoint = searchBiasPoint.current;

        const result = await locationGet<{ suggestions: PlaceSuggestion[] }>({
          action: "suggest",
          q: query,
          sessionToken: token,
          ...(biasPoint
            ? { lat: String(biasPoint.lat), lng: String(biasPoint.lng) }
            : {}),
        });

        if (active && sequence === searchSequence.current) {
          setSuggestions(result.suggestions || []);
        }
      } catch (error) {
        if (active && sequence === searchSequence.current) {
          setSuggestions([]);
          setLocationError(
            error instanceof Error ? error.message : "Location search failed.",
          );
        }
      } finally {
        if (active && sequence === searchSequence.current) {
          setSearchLoading(false);
        }
      }
    }, 220);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [searchText, searchEnabled, editing, mapPickerOpen]);

  /* -------------------------------------------------------
     COMMIT A LOCATION
  ------------------------------------------------------- */

function commitLocation(
  slot: LocationSlot,
  place: RoutePlace,
  advanceAfterSelection = false,
  preserveCurrentGps = false,
) {
  if (!isValidPoint(place.point)) {
    setLocationError("This location does not have valid coordinates.");
    return;
  }

  const keepGps =
    preserveCurrentGps &&
    slot === initialLocationSlot;

  if (keepGps && !isValidPoint(devicePoint)) {
    setLocationError(
      "Your actual GPS position is still being determined. Please try again.",
    );
    return;
  }

  // Keep the customer's actual GPS coordinates.
  // The selected suggestion only supplies the readable label.
  const committedPlace = keepGps
    ? { ...place, point: devicePoint! }
    : place;

  const nextPickup =
    slot === "pickup" ? committedPlace : pickup;

  const nextDelivery =
    slot === "delivery" ? committedPlace : delivery;

  // Preserve live GPS tracking when this is the current-location endpoint.
  manuallySelected.current[slot] = !keepGps;

  setSlotPlace(slot, () => committedPlace);

  sessionTokens.current[slot] = createPlacesSessionToken();

  setSearchText("");
  setSearchEnabled(false);
  setSuggestions([]);
  setResolvingId("");
  setFocusedSlot(null);

  Keyboard.dismiss();

  if (
    advanceAfterSelection &&
    !hasNavigated.current &&
    nextPickup &&
    nextDelivery
  ) {
    hasNavigated.current = true;
    navigateToNext(nextPickup, nextDelivery);
    return;
  }

  setEditing(slot === "pickup" ? "delivery" : "pickup");
}

  /* -------------------------------------------------------
     RESOLVE A GOOGLE PLACE SUGGESTION
  ------------------------------------------------------- */

  async function resolveSuggestion(suggestion: PlaceSuggestion) {
    if (!suggestion.placeId && !suggestion.id) return;
    if (resolvingId) return;

    const targetSlot = editing;
    const isMapSelection = mapPickerOpen;
    const preserveCustomerGps =
  !isMapSelection &&
  targetSlot === initialLocationSlot &&
  !manuallySelected.current[targetSlot];

if (
  preserveCustomerGps &&
  !isValidPoint(devicePoint)
) {
  setLocationError(
    "Your current GPS position is not ready yet.",
  );
  return;
}
    const token = sessionTokens.current[targetSlot];

    Keyboard.dismiss();
    setResolvingId(suggestion.id);
    setLocationError("");

    try {
      const result = await locationGet<{ point: GeoPoint; label: string }>({
        action: "resolve",
        placeId: suggestion.placeId || suggestion.id,
        sessionToken: token,
      });

      if (!isValidPoint(result.point)) {
        throw new Error("Google returned an invalid location.");
      }

const suggestionAddress =
  suggestion.fullAddress?.trim() ||
  [
    suggestion.label?.trim(),
    suggestion.subtitle?.trim(),
  ]
    .filter(Boolean)
    .join(", ");

const address =
  suggestionAddress ||
  result.label?.trim() ||
  suggestion.label;

const place = routePlaceFromAddress(
  address,
  preserveCustomerGps ? devicePoint! : result.point,
  suggestion.label || "Selected location",
);
      place.placeId = suggestion.placeId || suggestion.id;

      if (isMapSelection) {
        const region = toRegion(result.point);

        mapAddressSequence.current += 1;
        setMapAddressLoading(false);
        setReverseLoading(false);

        setMapSelectedPlace(place);
        setMapRegion(region);
        setMapAddressText(
          isReadableAddress(place.fullAddress) ? place.fullAddress : place.label,
        );
        mapAddressEdited.current = false;
        lastMapHandledPoint.current = result.point;
        searchBiasPoint.current = result.point;

        setSearchText("");
        setSearchEnabled(false);
        setSuggestions([]);
        sessionTokens.current[targetSlot] = createPlacesSessionToken();

        mapRef.current?.animateToRegion(region, 350);
        } else {
        commitLocation(
  targetSlot,
  place,
  true,
  preserveCustomerGps,
);
        }
    } catch (error) {
      setLocationError(
        error instanceof Error
          ? error.message
          : "Could not select this location.",
      );
    } finally {
      setResolvingId("");
    }
  }

  /* -------------------------------------------------------
     MAP REVERSE GEOCODING
  ------------------------------------------------------- */

  async function resolveMapAddress(point: GeoPoint, slot: LocationSlot) {
    const sequence = ++mapAddressSequence.current;
    const fallback = slot === "pickup" ? "Pickup location" : "Drop-off location";

    setMapAddressLoading(true);

    try {
      const result = await locationGet<{ point: GeoPoint; label: string }>({
        action: "reverse",
        lat: String(point.lat),
        lng: String(point.lng),
      });

      if (sequence !== mapAddressSequence.current) return;
      if (mapAddressEdited.current) return;

      if (isReadableAddress(result.label)) {
        setMapAddressText(result.label.trim());
      } else {
        setMapAddressText(fallback);
      }
    } catch {
      if (sequence !== mapAddressSequence.current) return;
      if (!mapAddressEdited.current) setMapAddressText(fallback);
    } finally {
      if (sequence === mapAddressSequence.current) setMapAddressLoading(false);
    }
  }

  /* -------------------------------------------------------
     OPEN / CLOSE MAP PICKER
  ------------------------------------------------------- */

  function openMapPicker(slot: LocationSlot) {
    const savedPlace = getSlotPlace(slot);
    const point =
      savedPlace?.point ||
      devicePoint || {
        lat: NAIROBI_REGION.latitude,
        lng: NAIROBI_REGION.longitude,
      };

    const region = toRegion(point);

    const savedAddress = isReadableAddress(savedPlace?.fullAddress)
      ? savedPlace!.fullAddress
      : isReadableAddress(savedPlace?.label)
        ? savedPlace!.label
        : "";

    mapAddressSequence.current += 1;
    setMapAddressLoading(false);
    setReverseLoading(false);

    setEditing(slot);
    setFocusedSlot(null);

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setResolvingId("");
    setLocationError("");

    setMapSelectedPlace(null);
    setMapRegion(region);
    setMapAddressText(savedAddress || "Finding address...");

    mapAddressEdited.current = false;
    lastMapHandledPoint.current = point;
    searchBiasPoint.current = point;

    sessionTokens.current[slot] = createPlacesSessionToken();
    setMapPickerOpen(true);
    Keyboard.dismiss();

    if (!savedAddress) void resolveMapAddress(point, slot);
  }

  function closeMapPicker() {
    mapAddressSequence.current += 1;
    setMapPickerOpen(false);
    setMapSelectedPlace(null);
    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setMapAddressFocused(false);
    setMapAddressLoading(false);
    setReverseLoading(false);
    mapAddressEdited.current = false;
    sessionTokens.current[editing] = createPlacesSessionToken();
    Keyboard.dismiss();
  }

  /* -------------------------------------------------------
     MAP MOVEMENT
  ------------------------------------------------------- */

  function handleMapRegionChange(region: Region) {
    const point = pointFromRegion(region);
    setMapRegion(region);

    const previousPoint = lastMapHandledPoint.current;
    if (previousPoint && nearlySamePoint(previousPoint, point)) return;

    lastMapHandledPoint.current = point;
    setMapSelectedPlace(null);
    mapAddressEdited.current = false;
    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    searchBiasPoint.current = point;
    setMapAddressText("Identifying place...");
    void resolveMapAddress(point, editing);
  }

  /* -------------------------------------------------------
     CONFIRM MAP LOCATION
  ------------------------------------------------------- */

  async function confirmMapLocation() {
    const point = pointFromRegion(mapRegion);

    if (!isValidPoint(point)) {
      setLocationError("Choose a valid point on the map.");
      return;
    }

    Keyboard.dismiss();

    const fallback = editing === "pickup" ? "Pickup location" : "Drop-off location";
    let address = mapAddressText.trim();

    if (!isReadableAddress(address)) {
      if (mapSelectedPlace && isReadableAddress(mapSelectedPlace.fullAddress)) {
        address = mapSelectedPlace.fullAddress;
      } else {
        setReverseLoading(true);
        try {
          const result = await locationGet<{ point: GeoPoint; label: string }>({
            action: "reverse",
            lat: String(point.lat),
            lng: String(point.lng),
          });
          if (isReadableAddress(result.label)) address = result.label.trim();
        } catch {
          // Coordinates remain authoritative even if reverse fails.
        } finally {
          setReverseLoading(false);
        }
      }
    }

    if (!isReadableAddress(address)) address = fallback;

    const place = routePlaceFromAddress(address, point, fallback);

    if (mapSelectedPlace && samePoint(mapSelectedPlace.point, point)) {
      place.placeId = mapSelectedPlace.placeId;
    }

    mapAddressSequence.current += 1;
    setMapPickerOpen(false);
    setMapSelectedPlace(null);
    setMapAddressFocused(false);

    commitLocation(editing, place);
  }

  /* -------------------------------------------------------
     RECENTER MAP
  ------------------------------------------------------- */

  async function recenterMap() {
    setMapLoading(true);
    setLocationError("");

    try {
      const permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted) {
        throw new Error("Allow location access to find your current position.");
      }

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      const point = pointFromPosition(position);
      const region = toRegion(point);

      setDevicePoint(point);
      setMapRegion(region);
      setMapSelectedPlace(null);
      mapAddressEdited.current = false;
      lastMapHandledPoint.current = point;
      searchBiasPoint.current = point;

      mapRef.current?.animateToRegion(region, 350);
      void resolveMapAddress(point, editing);
    } catch (error) {
      setLocationError(
        error instanceof Error
          ? error.message
          : "Could not find your current position.",
      );
    } finally {
      setMapLoading(false);
    }
  }

  /* -------------------------------------------------------
     SWAP LOCATIONS
  ------------------------------------------------------- */

  function swapLocations() {
    if (!pickup || !delivery) return;

    const nextPickup = delivery;
    const nextDelivery = pickup;

    setPickup(nextPickup);
    setDelivery(nextDelivery);

    manuallySelected.current.pickup = true;
    manuallySelected.current.delivery = true;

    setEditing("pickup");
    setFocusedSlot(null);
    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setLocationError("");

    sessionTokens.current.pickup = createPlacesSessionToken();
    sessionTokens.current.delivery = createPlacesSessionToken();

    Keyboard.dismiss();

  }

  /* -------------------------------------------------------
     SELECT RECENT PLACE
  ------------------------------------------------------- */

function selectRecentPlace(place: RoutePlace) {
  const targetSlot = focusedSlot || editing;
  commitLocation(targetSlot, place, true);
}

  /* -------------------------------------------------------
     LOCATION INPUT FIELD
  ------------------------------------------------------- */

  function renderLocationField(slot: LocationSlot, place: RoutePlace | null) {
    const isPickup = slot === "pickup";
    const isFocused = focusedSlot === slot;
    const isCurrentLocationField =
  slot === initialLocationSlot &&
  !manuallySelected.current[slot] &&
  !place;

const currentLocationPending =
  isCurrentLocationField &&
  !liveLocation.error &&
  (liveLocation.isLocating ||
    liveLocation.isResolvingAddress);
    const value = isFocused ? searchText : place?.label || "";

const placeholder = currentLocationPending
  ? liveLocation.point
    ? "Finding nearby road..."
    : "Getting your current location..."
  : isCurrentLocationField && liveLocation.error
    ? "Choose your location on the map"
    : slot === initialLocationSlot && !place && focusedSlot !== slot
      ? ""
      : isPickup
        ? "Enter pickup location"
        : "Enter drop-off location";

    return (
      <View
        onLayout={(event) => {
          const y = event.nativeEvent.layout.y;
          if (slot === "pickup") pickupRowY.current = y;
          else deliveryRowY.current = y;
        }}
        style={[
          styles.locationRow,
          {
            backgroundColor: colors.surfaceElevated,
            borderColor: isFocused ? colors.blue : colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.locationIcon,
            {
              backgroundColor: isPickup ? colors.blueSoft : colors.warningSoft,
            },
          ]}
        >
          <Ionicons
            name={isPickup ? "radio-button-on" : "location"}
            size={19}
            color={isPickup ? colors.blue : colors.amber}
          />
        </View>

        <View style={styles.locationText}>
          <Text style={[styles.locationLabel, { color: colors.textMuted }]}>
            {isPickup ? "PICK UP" : "DROP OFF"}
          </Text>

          <TextInput
            value={value}
            onFocus={() => focusLocationInput(slot)}
            onChangeText={handleMainSearchChange}
            placeholder={placeholder}
            placeholderTextColor={colors.textMuted}
            autoCorrect={false}
            autoCapitalize="words"
            selectTextOnFocus
            returnKeyType="search"
            blurOnSubmit={false}
            style={[styles.locationInput, { color: colors.text }]}
          />

          {!isFocused && place?.subtitle ? (
            <Text
              numberOfLines={1}
              style={[styles.locationSubtitle, { color: colors.textMuted }]}
            >
              {place.subtitle}
            </Text>
          ) : null}
        </View>
        {currentLocationPending ? (
  <ActivityIndicator
    size="small"
    color={colors.blue}
  />
) : null}
        {isFocused && value.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear this location"
            hitSlop={8}
            onPress={() => clearLocationField(slot)}
            style={[
              styles.clearButton,
              { backgroundColor: colors.surface },
            ]}
          >
            <Ionicons name="close-circle" size={20} color={colors.textMuted} />
          </Pressable>
        ) : null}

        {isFocused ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isPickup ? "Choose pickup on map" : "Choose drop-off on map"
            }
            hitSlop={10}
            onPress={() => openMapPicker(slot)}
            style={[styles.mapButton, { backgroundColor: colors.blueSoft }]}
          >
            <Ionicons name="map-outline" size={20} color={colors.blue} />
          </Pressable>
        ) : null}
      </View>
    );
  }

  /* -------------------------------------------------------
     SUGGESTION ROW
  ------------------------------------------------------- */

  function renderSuggestionRow(item: PlaceSuggestion) {
    const isResolving = resolvingId === item.id;

    return (
      <Pressable
        key={item.id}
        accessibilityRole="button"
        disabled={Boolean(resolvingId)}
        onPress={() => void resolveSuggestion(item)}
        style={[styles.suggestionRow, { borderBottomColor: colors.border }]}
      >
        <View style={[styles.suggestionIcon, { backgroundColor: colors.blueSoft }]}>
          {isResolving ? (
            <ActivityIndicator size="small" color={colors.blue} />
          ) : (
            <Ionicons name="location-outline" size={19} color={colors.blue} />
          )}
        </View>

        <View style={styles.suggestionText}>
          <Text
            numberOfLines={2}
            style={[styles.suggestionTitle, { color: colors.text }]}
          >
            {item.label}
          </Text>

          {item.subtitle ? (
            <Text
              numberOfLines={2}
              style={[styles.suggestionSubtitle, { color: colors.textMuted }]}
            >
              {item.subtitle}
            </Text>
          ) : null}
        </View>

        <Ionicons
          name="chevron-forward"
          size={17}
          color={colors.textMuted}
        />
      </Pressable>
    );
  }

  /* -------------------------------------------------------
     MAIN SUGGESTIONS
  ------------------------------------------------------- */

function renderMainSuggestions(slot: LocationSlot) {
  const shouldShow =
    !mapPickerOpen &&
    editing === slot &&
    focusedSlot === slot &&
    searchEnabled &&
    searchText.trim().length >= 3;

  if (!shouldShow) return null;

  return (
    <View
      style={[
        styles.listCard,
        styles.mainSuggestionCard,
        {
          backgroundColor: colors.surfaceElevated,
          borderColor: colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.suggestionHeader,
          { borderBottomColor: colors.border },
        ]}
      >
        <View
          style={[
            styles.suggestionHeaderIcon,
            { backgroundColor: colors.blueSoft },
          ]}
        >
          <Ionicons
            name="navigate-outline"
            size={16}
            color={colors.blue}
          />
        </View>

        <View style={styles.suggestionHeaderText}>
          <Text
            style={[
              styles.suggestionEyebrow,
              { color: colors.text },
            ]}
          >
            SUGGESTED PLACES
          </Text>

          <Text
            style={[
              styles.suggestionHint,
              { color: colors.textMuted },
            ]}
          >
            Choose the closest matching location
          </Text>
        </View>

        {searchLoading ? (
          <ActivityIndicator size="small" color={colors.blue} />
        ) : suggestions.length > 0 ? (
          <Text
            style={[
              styles.suggestionCount,
              { color: colors.blue },
            ]}
          >
            {suggestions.length} found
          </Text>
        ) : null}
      </View>

      {searchLoading && suggestions.length === 0 ? (
        <View style={styles.suggestionStateRow}>
          <ActivityIndicator size="small" color={colors.blue} />
          <Text
            style={[
              styles.suggestionStateText,
              { color: colors.textMuted },
            ]}
          >
            Finding nearby roads and places...
          </Text>
        </View>
      ) : suggestions.length > 0 ? (
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          style={styles.suggestionResults}
        >
          {suggestions.map((item) =>
            renderSuggestionRow(item)
          )}
        </ScrollView>
      ) : (
        <View style={styles.suggestionStateRow}>
          <Ionicons
            name="search-outline"
            size={19}
            color={colors.textMuted}
          />
          <Text
            style={[
              styles.suggestionStateText,
              { color: colors.textMuted },
            ]}
          >
            No matching places. Try a road, estate, building or landmark.
          </Text>
        </View>
      )}
    </View>
  );
}

  /* -------------------------------------------------------
     RECENT PLACE ROW
  ------------------------------------------------------- */

  function renderRecentPlace(place: RoutePlace, index: number) {
    return (
      <Pressable
        key={`${place.point.lat}-${place.point.lng}-${index}`}
        accessibilityRole="button"
        onPress={() => selectRecentPlace(place)}
        style={[styles.recentRow, { borderBottomColor: colors.border }]}
      >
        <View style={[styles.recentIcon, { backgroundColor: colors.surface }]}>
          <Ionicons name="time-outline" size={18} color={colors.textMuted} />
        </View>

        <View style={styles.suggestionText}>
          <Text
            numberOfLines={2}
            style={[styles.suggestionTitle, { color: colors.text }]}
          >
            {place.label}
          </Text>
        </View>

        <Ionicons
          name="arrow-up-left-box"
          size={17}
          color={colors.textMuted}
        />
      </Pressable>
    );
  }

  const showMapSuggestions =
    mapPickerOpen &&
    searchEnabled &&
    searchText.trim().length >= 3 &&
    suggestions.length > 0;

  const canSwap = Boolean(pickup && delivery);

  /* -------------------------------------------------------
     RENDER
  ------------------------------------------------------- */

  return (
<SafeAreaView
  edges={["top", "left", "right"]}
  style={[styles.safeRoot, { backgroundColor: colors.paper }]}
>
  <StatusBar
    barStyle={isDark ? "light-content" : "dark-content"}
  />

      <View style={[styles.screenBody, { backgroundColor: colors.paper }]}>
        {!mapPickerOpen ? (
          <KeyboardAvoidingView
            style={styles.flex}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={0}
          >
            <ScrollView
              ref={scrollRef}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[common.content, styles.mainContent]}
            >
<View style={styles.header}>
  <Pressable
    accessibilityRole="button"
    accessibilityLabel="Go back"
    onPress={() => {
      Keyboard.dismiss();
      router.back();
    }}
    style={[
      styles.backButton,
      {
        backgroundColor: colors.surfaceElevated,
        borderColor: colors.border,
      },
    ]}
  >
    <Ionicons name="arrow-back" size={20} color={colors.text} />
  </Pressable>

  <View style={styles.headerText}>
    <Text style={[styles.headerTitle, { color: colors.text }]}>
      Choose route
    </Text>
  </View>
</View>

              <View
                onLayout={(event) => {
                  routeCardY.current = event.nativeEvent.layout.y;
                }}
                style={styles.routeCard}
              >
                {renderLocationField("pickup", pickup)}
                {renderMainSuggestions("pickup")}

                <View style={styles.connector}>
                  <View
                    style={[styles.connectorLine, { backgroundColor: colors.border }]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Swap pickup and drop-off"
                    disabled={!canSwap}
                    onPress={swapLocations}
                    style={[
                      styles.swapButton,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        opacity: canSwap ? 1 : 0.4,
                      },
                    ]}
                  >
                    <Ionicons name="swap-vertical" size={19} color={colors.blue} />
                  </Pressable>
                </View>

                {renderLocationField("delivery", delivery)}
                {renderMainSuggestions("delivery")}
              </View>

              <View style={styles.recentSection}>
                <View style={styles.recentHeader}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>
                    Recent places
                  </Text>
                  <Ionicons name="time-outline" size={18} color={colors.textMuted} />
                </View>

                <View
                  style={[
                    styles.listCard,
                    {
                      backgroundColor: colors.surfaceElevated,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  {recentPlaces.length > 0 ? (
                    recentPlaces.map((place, index) =>
                      renderRecentPlace(place, index),
                    )
                  ) : (
                    <View style={styles.emptyRecent}>
                      <Ionicons
                        name="time-outline"
                        size={19}
                        color={colors.textMuted}
                      />
                      <Text
                        style={[styles.emptyRecentText, { color: colors.textMuted }]}
                      >
                        Your recent places will appear here
                      </Text>
                    </View>
                  )}
                </View>
              </View>

            </ScrollView>
          </KeyboardAvoidingView>
        ) : (
          <KeyboardAvoidingView
            style={styles.mapScreen}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={0}
          >
            <View style={[styles.mapHeader, { backgroundColor: colors.paper }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close map picker"
                onPress={closeMapPicker}
                style={[
                  styles.mapBackButton,
                  {
                    backgroundColor: colors.surfaceElevated,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Ionicons name="arrow-back" size={20} color={colors.text} />
              </Pressable>

              <View style={styles.mapHeaderText}>
                <Text style={[styles.mapHeaderTitle, { color: colors.text }]}>
                  Choose {editingLabel.toLowerCase()} spot
                </Text>
                <Text
                  style={[styles.mapHeaderSubtitle, { color: colors.textMuted }]}
                >
                  Move the map to position the pin
                </Text>
              </View>
            </View>

            <View
              style={[styles.mapArea, { backgroundColor: colors.mapBackground }]}
            >
              <MapView
                ref={mapRef}
                provider={PROVIDER_GOOGLE}
                style={StyleSheet.absoluteFill}
                initialRegion={mapRegion}
                customMapStyle={isDark ? DARK_MAP_STYLE : LIGHT_MAP_STYLE}
                mapType="standard"
                showsCompass={false}
                showsMyLocationButton={false}
                showsUserLocation={Boolean(devicePoint)}
                showsBuildings
                toolbarEnabled={false}
                rotateEnabled={false}
                pitchEnabled={false}
                onRegionChangeComplete={handleMapRegionChange}
              />

              <View pointerEvents="none" style={styles.fixedPin}>
                <Ionicons
                  name="location"
                  size={43}
                  color={editing === "pickup" ? colors.blue : colors.amber}
                />
                <View
                  style={[styles.pinShadow, { backgroundColor: colors.text }]}
                />
              </View>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Recenter on current location"
                onPress={() => void recenterMap()}
                style={[
                  styles.recenterButton,
                  {
                    backgroundColor: colors.surfaceElevated,
                    borderColor: colors.border,
                  },
                ]}
              >
                {mapLoading ? (
                  <ActivityIndicator size="small" color={colors.blue} />
                ) : (
                  <Ionicons name="locate" size={22} color={colors.blue} />
                )}
              </Pressable>
            </View>

            <ScrollView
              ref={mapBottomSheetRef}
              style={[
                styles.mapBottomSheetScroll,
                {
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.border,
                },
              ]}
              contentContainerStyle={styles.mapBottomSheet}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="none"
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
            >
              <Text style={[styles.mapConfirmTitle, { color: colors.text }]}>
                {editing === "pickup"
                  ? "Confirm pickup spot"
                  : "Confirm drop-off spot"}
              </Text>

              <Text
                style={[styles.mapConfirmSubtitle, { color: colors.textMuted }]}
              >
                Confirm the place name for this exact map point.
              </Text>

              <View
                style={[
                  styles.mapAddressInputBox,
                  {
                    backgroundColor: colors.input,
                    borderColor: mapAddressFocused
                      ? colors.blue
                      : colors.border,
                  },
                ]}
              >
                <Ionicons
                  name="location-outline"
                  size={19}
                  color={colors.textMuted}
                />

                <TextInput
                  value={mapAddressText}
                  onFocus={() => {
                    setMapAddressFocused(true);
                    requestAnimationFrame(() => {
                      mapBottomSheetRef.current?.scrollTo({ y: 0, animated: true });
                    });
                  }}
                  onBlur={() => setMapAddressFocused(false)}
                  onChangeText={handleMapAddressChange}
                  placeholder="Place name, road or area"
                  placeholderTextColor={colors.textMuted}
                  autoCorrect={false}
                  autoCapitalize="words"
                  selectTextOnFocus
                  returnKeyType="search"
                  blurOnSubmit={false}
                  style={[styles.mapAddressInput, { color: colors.text }]}
                />

                {mapAddressLoading || searchLoading ? (
                  <ActivityIndicator size="small" color={colors.blue} />
                ) : mapAddressText ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear place name"
                    hitSlop={8}
                    onPress={() => {
                      mapAddressEdited.current = true;
                      setMapAddressText("");
                      setSearchText("");
                      setSearchEnabled(false);
                      setSuggestions([]);
                      setMapSelectedPlace(null);
                    }}
                  >
                    <Ionicons
                      name="close-circle"
                      size={20}
                      color={colors.textMuted}
                    />
                  </Pressable>
                ) : null}
              </View>

              {showMapSuggestions ? (
                <View
                  style={[
                    styles.listCard,
                    styles.mapSuggestionCard,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  {suggestions.map((item) => renderSuggestionRow(item))}
                </View>
              ) : null}

              <Pressable
                accessibilityRole="button"
                disabled={reverseLoading}
                onPress={() => void confirmMapLocation()}
                style={[
                  styles.confirmMapButton,
                  { backgroundColor: colors.blue },
                  reverseLoading && { opacity: 0.7 },
                ]}
              >
                {reverseLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Text style={styles.confirmMapButtonText}>
                      Confirm {editing === "pickup" ? "pickup" : "drop-off"} spot
                    </Text>
                    <Ionicons name="checkmark" size={20} color="#FFFFFF" />
                  </>
                )}
              </Pressable>
            </ScrollView>
          </KeyboardAvoidingView>
        )}
      </View>
    </SafeAreaView>
  );
}

/* =========================================================
   STYLES
========================================================= */

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeRoot: { flex: 1 },
  screenBody: { flex: 1 },

  mainContent: {
    paddingTop: 10,
    paddingBottom: 38,
    gap: 0,
  },

header: {
  minHeight: 43,
  alignItems: "center",
  justifyContent: "center",
  marginBottom: 24,
  position: "relative",
},

backButton: {
  width: 43,
  height: 43,
  borderRadius: 14,
  alignItems: "center",
  justifyContent: "center",
  borderWidth: 1,
  position: "absolute",
  left: 0,
  zIndex: 2,
},

headerText: {
  width: "100%",
  alignItems: "center",
  justifyContent: "center",
},

headerTitle: {
  fontSize: 23,
  lineHeight: 29,
  fontWeight: "900",
  textAlign: "center",
},

  routeCard: {
    gap: 0,
    marginBottom: 28,
  },

  locationRow: {
    minHeight: 82,
    borderRadius: 17,
    borderWidth: 1.5,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },

  locationIcon: {
    width: 39,
    height: 39,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },

  locationText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },

  locationLabel: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.9,
  },

  locationInput: {
    minHeight: 25,
    paddingHorizontal: 0,
    paddingVertical: 0,
    margin: 0,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "800",
  },

  locationSubtitle: {
    fontSize: 11,
    lineHeight: 15,
  },

  clearButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },

  mapButton: {
    width: 39,
    height: 39,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  connector: {
    height: 45,
    justifyContent: "center",
    alignItems: "center",
  },

  connectorLine: {
    position: "absolute",
    width: 2,
    height: "100%",
  },

  swapButton: {
    width: 35,
    height: 35,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  listCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },

mainSuggestionCard: {
  marginTop: 9,
  maxHeight: 295,
  borderRadius: 19,
  shadowColor: "#000535",
  shadowOffset: { width: 0, height: 6 },
  shadowOpacity: 0.08,
  shadowRadius: 15,
  elevation: 3,
},

suggestionRow: {
  minHeight: 70,
  paddingHorizontal: 14,
  paddingVertical: 11,
  flexDirection: "row",
  alignItems: "center",
  gap: 12,
  borderBottomWidth: StyleSheet.hairlineWidth,
},

suggestionIcon: {
  width: 40,
  height: 40,
  borderRadius: 13,
  alignItems: "center",
  justifyContent: "center",
},

suggestionTitle: {
  fontSize: 14,
  lineHeight: 19,
  fontWeight: "800",
},

suggestionSubtitle: {
  fontSize: 12,
  lineHeight: 16,
},
 
suggestionText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
 },

  suggestionHeader: {
  minHeight: 60,
  paddingHorizontal: 14,
  paddingVertical: 10,
  flexDirection: "row",
  alignItems: "center",
  gap: 10,
  borderBottomWidth: StyleSheet.hairlineWidth,
},

suggestionHeaderIcon: {
  width: 34,
  height: 34,
  borderRadius: 11,
  alignItems: "center",
  justifyContent: "center",
},

suggestionHeaderText: {
  flex: 1,
  minWidth: 0,
  gap: 3,
},

suggestionEyebrow: {
  fontSize: 10,
  fontWeight: "900",
  letterSpacing: 0.8,
},

suggestionHint: {
  fontSize: 11,
  lineHeight: 15,
},

suggestionCount: {
  fontSize: 10,
  fontWeight: "900",
},

suggestionResults: {
  maxHeight: 225,
},

suggestionStateRow: {
  minHeight: 68,
  paddingHorizontal: 15,
  paddingVertical: 12,
  flexDirection: "row",
  alignItems: "center",
  gap: 11,
},

suggestionStateText: {
  flex: 1,
  fontSize: 12,
  lineHeight: 18,
  fontWeight: "600",
},

  recentSection: {
    gap: 10,
    marginTop: 0,
  },

  recentHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 1,
  },

  recentRow: {
    minHeight: 62,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  recentIcon: {
    width: 37,
    height: 37,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  emptyRecent: {
    minHeight: 65,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },

  emptyRecentText: {
    fontSize: 12,
    fontWeight: "600",
  },

  sectionTitle: {
    fontSize: 15,
    fontWeight: "900",
  },


  mapScreen: {
    flex: 1,
    minHeight: 0,
  },

  mapHeader: {
    minHeight: 66,
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },

  mapBackButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  mapHeaderText: { flex: 1, gap: 3 },

  mapHeaderTitle: {
    fontSize: 16,
    fontWeight: "900",
  },

  mapHeaderSubtitle: {
    fontSize: 11,
    fontWeight: "600",
  },

  mapArea: {
    flex: 1,
    minHeight: 100,
    position: "relative",
    overflow: "hidden",
  },

  fixedPin: {
    position: "absolute",
    top: "50%",
    left: "50%",
    marginLeft: -21,
    marginTop: -40,
    alignItems: "center",
  },

  pinShadow: {
    width: 7,
    height: 4,
    borderRadius: 5,
    opacity: 0.3,
    marginTop: -2,
  },

  recenterButton: {
    position: "absolute",
    right: 15,
    bottom: 20,
    width: 47,
    height: 47,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    elevation: 4,
  },

  mapBottomSheetScroll: {
    flexGrow: 0,
    flexShrink: 1,
    maxHeight: "58%",
    borderTopWidth: 1,
  },

  mapBottomSheet: {
    paddingHorizontal: 17,
    paddingTop: 15,
    paddingBottom: 14,
    gap: 9,
  },

  mapConfirmTitle: {
    fontSize: 16,
    fontWeight: "900",
  },

  mapConfirmSubtitle: {
    fontSize: 12,
    lineHeight: 18,
  },

  mapAddressInputBox: {
    minHeight: 52,
    paddingHorizontal: 13,
    borderRadius: 14,
    borderWidth: 1.5,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },

  mapAddressInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 49,
    paddingVertical: 0,
    fontSize: 13,
    fontWeight: "700",
  },

  mapSuggestionCard: {
    maxHeight: 185,
  },

  confirmMapButton: {
    minHeight: 51,
    borderRadius: 15,
    paddingHorizontal: 16,
    marginTop: 5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },

  confirmMapButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "900",
  },
});