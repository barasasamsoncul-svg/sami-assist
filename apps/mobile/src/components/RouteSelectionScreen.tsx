import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Image,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import type { ImageSourcePropType } from "react-native";
import MapView, {
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type Region,
} from "react-native-maps";
import * as Location from "expo-location";
import {
  Ionicons,
  MaterialCommunityIcons,
} from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { useLiveLocation } from "@/hooks/useLiveLocation";
import { apiRequest, dispatchGet, locationGet } from "@/api";
import {
  spacing as themeSpacing,
  useSaMiTheme,
} from "@/theme";
import {
  savePickupDeliveryRouteUpdate,
  saveLiveTrackingRouteUpdate,
} from "@/features/errands/pickup-delivery-route-draft";

type RouteMode = "send" | "receive";
type StopLocationSlot = "stop1" | "stop2" | "stop3" | "stop4" | "stop5";
type LocationSlot = "pickup" | "delivery" | StopLocationSlot;
type TransportType = "bicycle" | "motorbike" | "vehicle";
type RouteStopValue = {
  label: string;
  latitude: number;
  longitude: number;
};
const MAX_ROUTE_STOPS = 5;
const STOP_LOCATION_SLOTS: StopLocationSlot[] = [
  "stop1", "stop2", "stop3", "stop4", "stop5",
];
function stopIndexForSlot(slot: LocationSlot): number | null {
  const index = STOP_LOCATION_SLOTS.indexOf(slot as StopLocationSlot);
  return index >= 0 ? index : null;
}

type GeoPoint = {
  lat: number;
  lng: number;
};

type TextInputHandle = {
  focus: () => void;
};

type RoutePlace = {
  label: string;
  subtitle: string;
  fullAddress: string;
  point: GeoPoint;
  placeId?: string;
  source?: "gps" | "search" | "map" | "recent";
};

type MatchRange = {
  startOffset: number;
  endOffset: number;
};

type PlaceSuggestion = {
  id: string;
  placeId?: string;
  label: string;
  subtitle: string;
  fullAddress: string;
  types?: string[];
  labelMatches?: MatchRange[];
  subtitleMatches?: MatchRange[];
};

type ErrandHistoryItem = {
  pickup_location?: string | null;
  pickup_latitude?: string | number | null;
  pickup_longitude?: string | number | null;
  destination_location?: string | null;
  destination_latitude?: string | number | null;
  destination_longitude?: string | number | null;
};

type RoadRoute = {
  distanceMeters: number;
  distanceKm: number;
  durationSeconds: number;
  coordinates: [number, number][];
};

type TransportQuote = {
  transportType: TransportType;
  available: boolean;
  amount: number | null;
  serviceFeeAmount?: number | null;
  itemSizeFee?: number;
  valueSurcharge?: number;
  currency?: string;
};

type TransportQuotesResponse = {
  quotes: TransportQuote[];
  route: {
    distanceKm: number;
    distanceMeters: number;
    durationSeconds: number;
    coordinates: [number, number][];
  };
};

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
  {
    featureType: "road",
    elementType: "geometry",
    stylers: [{ color: "#FFFFFF" }],
  },
  {
    featureType: "road",
    elementType: "geometry.stroke",
    stylers: [{ color: "#D9E2EF" }],
  },
  {
    featureType: "water",
    elementType: "geometry",
    stylers: [{ color: "#DDEAF7" }],
  },
  {
    featureType: "poi.park",
    elementType: "geometry",
    stylers: [{ color: "#E4EEE7" }],
  },
];

const DARK_MAP_STYLE: any[] = [
  { elementType: "geometry", stylers: [{ color: "#18283B" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#A9B8CC" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#18283B" }] },
  {
    featureType: "road",
    elementType: "geometry",
    stylers: [{ color: "#30445D" }],
  },
  {
    featureType: "road",
    elementType: "geometry.stroke",
    stylers: [{ color: "#24374D" }],
  },
  {
    featureType: "water",
    elementType: "geometry",
    stylers: [{ color: "#0B1728" }],
  },
  {
    featureType: "poi",
    elementType: "labels.text.fill",
    stylers: [{ color: "#91A3B8" }],
  },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
];

const TRANSPORT_OPTIONS: {
  type: TransportType;
  title: string;
  image: ImageSourcePropType;
}[] = [
  {
    type: "bicycle",
    title: "Bicycle",
    image: require("../../assets/transport/sami-bicycle-delivery.png"),
  },
  {
    type: "motorbike",
    title: "Motorbike",
    image: require("../../assets/transport/sami-motorbike-delivery.png"),
  },
  {
    type: "vehicle",
    title: "Vehicle",
    image: require("../../assets/transport/sami-car-delivery.png"),
  },
];

function createPlacesSessionToken() {
  return (
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 12)
  ).slice(0, 36);
}

function isValidPoint(
  point: GeoPoint | null | undefined,
): point is GeoPoint {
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
  return {
    lat: region.latitude,
    lng: region.longitude,
  };
}

function routePlaceFromAddress(
  address: string,
  point: GeoPoint,
  fallbackLabel: string,
  source: RoutePlace["source"],
): RoutePlace {
  const fullAddress = address.trim();
  const parts = fullAddress
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  return {
    label: parts[0] || fallbackLabel,
    subtitle: parts.slice(1, 4).join(", "),
    fullAddress: fullAddress || fallbackLabel,
    point,
    source,
  };
}


function isReadableAddress(value: string | null | undefined) {
  const address = value?.trim();

  if (!address) return false;

  return ![
    "current location",
    "finding current location",
    "finding address",
    "identifying location",
    "identifying place",
    "pickup location",
    "drop-off location",
    "drop off location",
    "selected location",
    "pinned location",
  ].includes(address.toLowerCase());
}

function formatCoordinate(value: number) {
  return value.toFixed(7);
}

function formatDistance(distanceKm: number) {
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m`;
  }

  return `${distanceKm.toFixed(1)} km`;
}

function formatDuration(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));

  if (minutes < 60) {
    return `${minutes} min`;
  }

  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;

  return remainder
    ? `${hours} hr ${remainder} min`
    : `${hours} hr`;
}

function formatKes(amount: number) {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

function getTransportLabel(type: TransportType) {
  return (
    TRANSPORT_OPTIONS.find((option) => option.type === type)?.title ??
    type
  );
}

type SuggestionIconName =
  keyof typeof MaterialCommunityIcons.glyphMap;

const PLACE_TYPE_ICON_MAP: Record<string, SuggestionIconName> = {
  mosque: "mosque",
  church: "church",
  hindu_temple: "temple-hindu",
  buddhist_temple: "temple-buddhist",
  synagogue: "synagogue",

  school: "school",
  primary_school: "school",
  secondary_school: "school",
  university: "school",

  hospital: "hospital-building",
  medical_center: "hospital-building",
  medical_clinic: "hospital-building",
  pharmacy: "hospital-building",
  doctor: "hospital-building",

  restaurant: "silverware-fork-knife",
  cafe: "coffee",

  supermarket: "cart",
  grocery_store: "cart",
  shopping_mall: "shopping",
  store: "store",

  bank: "bank",
  hotel: "bed",
  lodging: "bed",
  airport: "airplane",
  bus_station: "bus",
  train_station: "train",
  gas_station: "gas-station",
  parking: "parking",
  park: "pine-tree",
  office: "office-building",
};

function getSuggestionIcon(
  types?: string[],
): SuggestionIconName {
  for (const type of types ?? []) {
    const icon = PLACE_TYPE_ICON_MAP[type];

    if (icon) return icon;
  }

  return "map-marker-outline";
}

type HighlightPart = {
  text: string;
  matched: boolean;
};

function getSuggestionTextParts(
  value: string,
  matches?: MatchRange[],
  query?: string,
): HighlightPart[] {
  const characters = Array.from(value);
  let resolvedMatches = matches ?? [];

  // Fall back to the customer's actual search text.
  if (!resolvedMatches.length && query?.trim()) {
    const queryCharacters = Array.from(
      query.trim().toLocaleLowerCase(),
    );

    const valueCharacters = characters.map((character) =>
      character.toLocaleLowerCase(),
    );

    const start = valueCharacters.findIndex((_, index) =>
      queryCharacters.every(
        (character, offset) =>
          valueCharacters[index + offset] === character,
      ),
    );

    if (start >= 0) {
      resolvedMatches = [
        {
          startOffset: start,
          endOffset: start + queryCharacters.length,
        },
      ];
    }
  }

  if (!resolvedMatches.length) {
    return [{ text: value, matched: false }];
  }

  const ranges = [...resolvedMatches].sort(
    (a, b) => a.startOffset - b.startOffset,
  );

  const parts: HighlightPart[] = [];
  let cursor = 0;

  for (const range of ranges) {
    const start = Math.max(
      cursor,
      Math.min(characters.length, range.startOffset),
    );

    const end = Math.max(
      start,
      Math.min(characters.length, range.endOffset),
    );

    if (start > cursor) {
      parts.push({
        text: characters.slice(cursor, start).join(""),
        matched: false,
      });
    }

    if (end > start) {
      parts.push({
        text: characters.slice(start, end).join(""),
        matched: true,
      });
    }

    cursor = end;
  }

  if (cursor < characters.length) {
    parts.push({
      text: characters.slice(cursor).join(""),
      matched: false,
    });
  }

  return parts;
}

export default function RouteSelectionScreen({
  mode,
  serviceCategory = "pickup_delivery",
}: {
  mode: RouteMode;
  serviceCategory?: "pickup_delivery" | "shopping";
}) {
  const routeEditParams = useLocalSearchParams<{
    reviewEdit?: string;
    liveTrackingEdit?: string;
    errandId?: string;
    pickupLat?: string; pickupLng?: string; pickupLabel?: string;
    deliveryLat?: string; deliveryLng?: string; deliveryLabel?: string;
    transportType?: string; transportFareAmount?: string;
    routeDistanceKm?: string; routeDurationSeconds?: string;
    accountMode?: string; servicePaymentMethod?: string;
    routeStops?: string;
    routeEditable?: string;
    routeEditTarget?: string;
    addStopOnOpen?: string;
    removeStopIndex?: string;
    focusStopIndex?: string;
    completedStopsCount?: string;
    activeTripStopAdditionOnly?: string;
    serviceFeeAmount?: string;
    itemSize?: string;
    itemBudgetAmount?: string;
    priority?: string;
    rebookPrefill?: string;
  }>();

  const isReviewEdit = routeEditParams.reviewEdit === "1";
  const isLiveTrackingEdit =
    routeEditParams.liveTrackingEdit === "1";
    const isRebookPrefill = routeEditParams.rebookPrefill === "1";
  const activeTripStopAdditionOnly =
    isLiveTrackingEdit &&
    routeEditParams.activeTripStopAdditionOnly === "1";
  const routeEditTarget: "pickup" | "delivery" | "add_stop" | "stops" | "all" =
    ["pickup", "delivery", "add_stop", "stops", "all"].includes(routeEditParams.routeEditTarget || "")
      ? routeEditParams.routeEditTarget as "pickup" | "delivery" | "add_stop" | "stops" | "all"
      : routeEditParams.addStopOnOpen === "1"
        ? "add_stop"
        : "all";
  const completedStopsCount = Math.max(
    0,
    Math.floor(Number(routeEditParams.completedStopsCount) || 0),
  );
  const removeStopIndex =
    routeEditParams.removeStopIndex?.trim()
      ? Number(routeEditParams.removeStopIndex)
      : Number.NaN;
  const focusStopIndex =
    routeEditParams.focusStopIndex?.trim()
      ? Number(routeEditParams.focusStopIndex)
      : Number.NaN;

  const reviewEditApplied = useRef(false);
const {
  colors,
  isDark,
  common,
  spacing,
  showOverlay,
  hideOverlay,
} = useSaMiTheme();
  const { height: windowHeight } = useWindowDimensions();

  const panelHeight = Math.max(
    238,
    Math.min(330, Math.round(windowHeight * 0.32)),
  );

  const [screenActive, setScreenActive] = useState(true);
  const liveLocation = useLiveLocation(screenActive);

  // Send uses the customer's GPS position as pickup.
  // Receive uses the customer's GPS position as drop-off.
  const initialLocationSlot: LocationSlot =
    mode === "send" ? "pickup" : "delivery";

  const [pickup, setPickup] = useState<RoutePlace | null>(null);
  const [delivery, setDelivery] = useState<RoutePlace | null>(null);
  const [stops, setStops] = useState<Array<RoutePlace | null>>([]);

  const [devicePoint, setDevicePoint] = useState<GeoPoint | null>(null);

  const [focusedSlot, setFocusedSlot] =
    useState<LocationSlot | null>(null);
  const [mapPickerSlot, setMapPickerSlot] =
  useState<LocationSlot | null>(null);
  const [searchText, setSearchText] = useState("");
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  
  const [resolvingId, setResolvingId] = useState("");

  const [history, setHistory] = useState<ErrandHistoryItem[]>([]);

  const [mapRegion, setMapRegion] =
    useState<Region>(NAIROBI_REGION);

  const [mapAddress, setMapAddress] = useState("");
  const [mapReverseLoading, setMapReverseLoading] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [mapLoading, setMapLoading] = useState(false);

  const [roadRoute, setRoadRoute] = useState<RoadRoute | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeUnavailable, setRouteUnavailable] = useState(false);

  const [quotes, setQuotes] = useState<TransportQuote[]>([]);
  const [quotesLoading, setQuotesLoading] = useState(false);
  const [quotesUnavailable, setQuotesUnavailable] = useState(false);

  const [selectedTransport, setSelectedTransport] =
    useState<TransportType | null>(null);
  const [accountMode, setAccountMode] =
  useState<"personal" | "business">("personal");

const [paymentMethod, setPaymentMethod] =
  useState<"cash" | "in_app">("cash");

const [paymentAvailability, setPaymentAvailability] = useState({
  cash: true,
  mpesaInApp: false,
});
const [continuing, setContinuing] = useState(false);

  const mapRef = useRef<MapView | null>(null);

const inputRefs = useRef<Record<LocationSlot, TextInputHandle | null>>({
  pickup: null,
  delivery: null,
  stop1: null,
  stop2: null,
  stop3: null,
  stop4: null,
  stop5: null,
});

  const searchBiasPoint = useRef<GeoPoint | null>(null);
  const lastPickerPoint = useRef<GeoPoint | null>(null);

  const searchSequence = useRef(0);
  const routeSequence = useRef(0);
  const mapReverseSequence = useRef(0);

  const mapReverseTimer =
    useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasSeededGps = useRef(false);
  const hasInitialCamera = useRef(false);

  const manuallySelected = useRef<Record<LocationSlot, boolean>>({
    pickup: false,
    delivery: false,
    stop1: true,
    stop2: true,
    stop3: true,
    stop4: true,
    stop5: true,
  });

  const initialLocationWasGps = useRef(false);

  const sessionTokens = useRef<Record<LocationSlot, string>>({
    pickup: createPlacesSessionToken(),
    delivery: createPlacesSessionToken(),
    stop1: createPlacesSessionToken(),
    stop2: createPlacesSessionToken(),
    stop3: createPlacesSessionToken(),
    stop4: createPlacesSessionToken(),
    stop5: createPlacesSessionToken(),
  });

  const routeStopsPayload = useMemo<RouteStopValue[]>(
    () => stops.map((place) => ({
      label: place?.fullAddress || place?.label || "",
      latitude: place?.point.lat ?? NaN,
      longitude: place?.point.lng ?? NaN,
    })),
    [stops],
  );

  const routeStopsJson = useMemo(
    () => JSON.stringify(routeStopsPayload),
    [routeStopsPayload],
  );

  const stopsAreComplete = stops.every(
    (place) => Boolean(place && isValidPoint(place.point)),
  );

  const canShowRoute = Boolean(
    isValidPoint(pickup?.point) &&
      isValidPoint(delivery?.point) &&
      stopsAreComplete,
  );

  const canEditLiveRoute =
    !isLiveTrackingEdit || routeEditParams.routeEditable !== "0";

  function isLocationSlotEditable(slot: LocationSlot): boolean {
    if (!isLiveTrackingEdit) return true;
    if (!canEditLiveRoute) return false;
    if (routeEditTarget === "pickup") return slot === "pickup";
    if (routeEditTarget === "delivery") return slot === "delivery";
    if (routeEditTarget === "add_stop") {
      const index = stopIndexForSlot(slot);
      return index !== null && !stops[index];
    }
    if (routeEditTarget === "stops") {
      const index = stopIndexForSlot(slot);
      return index !== null && index >= completedStopsCount;
    }
    return routeEditTarget === "all" && !activeTripStopAdditionOnly;
  }

  const canAddStops =
    !isLiveTrackingEdit ||
    routeEditTarget === "add_stop" ||
    routeEditTarget === "stops" ||
    (routeEditTarget === "all" && !activeTripStopAdditionOnly);
  const canRemoveStops =
    !isLiveTrackingEdit ||
    routeEditTarget === "stops" ||
    (routeEditTarget === "all" && !activeTripStopAdditionOnly);
  const canSwapLocations =
    !isLiveTrackingEdit ||
    (routeEditTarget === "all" && !activeTripStopAdditionOnly);

  const selectedQuote = selectedTransport
    ? quotes.find(
        (quote) =>
          quote.transportType === selectedTransport &&
          quote.available &&
          quote.amount !== null,
      )
    : undefined;
   
    function showRouteError(message: string) {
  showOverlay({
    type: "error",
    title: "Route selection",
    message,
    showState: false,
  });
}

    const openPaymentMethodOverlay = useCallback(() => {
  const methods: {
    value: "cash" | "in_app";
    label: string;
    icon: "cash-outline" | "phone-portrait-outline";
  }[] = [];

  if (paymentAvailability.cash) {
    methods.push({
      value: "cash",
      label: "Cash",
      icon: "cash-outline",
    });
  }

  if (paymentAvailability.mpesaInApp) {
    methods.push({
      value: "in_app",
      label: "M-PESA",
      icon: "phone-portrait-outline",
    });
  }

  if (methods.length === 0) {
    showOverlay({
      type: "warning",
      title: "Payment unavailable",
      message: "No payment method is currently available. Please try again later.",
      showState: false,
    });
    return;
  }

  showOverlay({
    type: "info",
    title: "Payment method",
    message: "Choose how you would like to pay.",
    showState: false,
    children: (
      <View style={{ gap: spacing.sm }}>
        {methods.map((method) => {
          const selected = paymentMethod === method.value;

          return (
            <Pressable
              key={method.value}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => {
                setPaymentMethod(method.value);
                hideOverlay();
              }}
              style={({ pressed }) => ({
                minHeight: 56,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: selected
                  ? colors.blue
                  : colors.border,
                backgroundColor: selected
                  ? colors.blueSoft
                  : colors.surfaceElevated,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.sm,
                flexDirection: "row",
                alignItems: "center",
                gap: spacing.md,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Ionicons
                name={method.icon}
                size={21}
                color={colors.text}
              />

              <Text
                style={{
                  flex: 1,
                  color: colors.text,
                  fontSize: 15,
                  fontWeight: "800",
                }}
              >
                {method.label}
              </Text>

              {selected ? (
                <Ionicons
                  name="checkmark-circle"
                  size={21}
                  color={colors.blue}
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    ),
  });
}, [
  paymentAvailability,
  paymentMethod,
  spacing,
  colors,
  showOverlay,
  hideOverlay,
]);

  useFocusEffect(
    useCallback(() => {
      setScreenActive(true);
      setContinuing(false);

      return () => {
        setScreenActive(false);
      };
    }, []),
  );
useEffect(() => {
  let active = true;

  dispatchGet<{
    paymentMethods?: {
      cash?: boolean;
      mpesaInApp?: boolean;
    };
  }>("paymentMethods")
    .then((result) => {
      if (!active) return;

      const next = {
        cash: result.paymentMethods?.cash === true,
        mpesaInApp: result.paymentMethods?.mpesaInApp === true,
      };

      setPaymentAvailability(next);

      setPaymentMethod((current) => {
        if (current === "in_app" && next.mpesaInApp) {
          return "in_app";
        }

        if (next.cash) return "cash";
        if (next.mpesaInApp) return "in_app";

        return "cash";
      });
    })
    .catch(() => {
      // Keep Cash as the default fallback.
    });

  return () => {
    active = false;
  };
}, []);

  useEffect(() => {
    return () => {
      if (mapReverseTimer.current) {
        clearTimeout(mapReverseTimer.current);
      }
    };
  }, []);

  const recentPlaces = useMemo(() => {
    const places: RoutePlace[] = [];
    const seen = new Set<string>();

    const addPlace = (
      labelValue: string | null | undefined,
      latValue: string | number | null | undefined,
      lngValue: string | number | null | undefined,
    ) => {
      const label = labelValue?.trim() || "";
      const lat = Number(latValue);
      const lng = Number(lngValue);

      const point = { lat, lng };

      if (!label || !isValidPoint(point)) return;

      const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;

      if (seen.has(key)) return;

      seen.add(key);

      places.push({
        label,
        subtitle: "",
        fullAddress: label,
        point,
        source: "recent",
      });
    };

    for (const errand of history) {
      addPlace(
        errand.pickup_location,
        errand.pickup_latitude,
        errand.pickup_longitude,
      );

      addPlace(
        errand.destination_location,
        errand.destination_latitude,
        errand.destination_longitude,
      );
    }

    return places.slice(0, 8);
  }, [history]);

  function getSlotPlace(slot: LocationSlot): RoutePlace | null {
    if (slot === "pickup") return pickup;
    if (slot === "delivery") return delivery;
    const index = stopIndexForSlot(slot);
    return index === null ? null : stops[index] ?? null;
  }

  function setSlotPlace(
    slot: LocationSlot,
    place: RoutePlace | null,
  ) {
    if (slot === "pickup") {
      setPickup(place);
    } else if (slot === "delivery") {
      setDelivery(place);
    } else {
      const index = stopIndexForSlot(slot);
      if (index === null) return;
      setStops((current) => {
        const next = [...current];
        while (next.length <= index) next.push(null);
        next[index] = place;
        return next;
      });
    }
  }

  function addStop() {
    if (!canEditLiveRoute || !canAddStops) return;
    if (stops.length >= MAX_ROUTE_STOPS) return;
    const nextSlot = STOP_LOCATION_SLOTS[stops.length];
    if (!nextSlot) return;
    setStops((current) => [...current, null]);
    setFocusedSlot(nextSlot);
    setMapPickerSlot(null);
    clearSearchState();
    setSearchText("");
  }

  function removeStop(index: number) {
    if (
      !canEditLiveRoute ||
      !canRemoveStops ||
      (isLiveTrackingEdit && index < completedStopsCount)
    ) return;
    setStops((current) => current.filter((_, currentIndex) => currentIndex !== index));
    setFocusedSlot(null);
    setMapPickerSlot(null);
    clearSearchState();
    Keyboard.dismiss();
  }

  function clearSearchState() {
    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    
    setResolvingId("");
  }

  function animateMapTo(
    point: GeoPoint,
    regionDelta = 0.012,
  ) {
    if (!isValidPoint(point)) return;

    const region: Region = {
      latitude: point.lat,
      longitude: point.lng,
      latitudeDelta: regionDelta,
      longitudeDelta: regionDelta,
    };

    setMapRegion(region);
    mapRef.current?.animateToRegion(region, 350);
  }

function focusLocationInput(slot: LocationSlot) {
  if (!isLocationSlotEditable(slot)) {
    Keyboard.dismiss();
    return;
  }
  const place = getSlotPlace(slot);

  // This is text search, not map picking.
  setFocusedSlot(slot);
  setMapPickerSlot(null);

  

  setSearchText(place?.label || place?.fullAddress || "");
  setSearchEnabled(false);

  setSuggestions([]);
setResolvingId("");

  sessionTokens.current[slot] = createPlacesSessionToken();
}

function openMapPicker(slot: LocationSlot) {
  if (!isLocationSlotEditable(slot)) return;
  Keyboard.dismiss();

  // Stop text search.
  setFocusedSlot(null);
  clearSearchState();

  // Activate the map picker for only this endpoint.
  setMapPickerSlot(slot);

 
  setMapAddress("");
  setMapReverseLoading(false);

  mapReverseSequence.current += 1;

  if (mapReverseTimer.current) {
    clearTimeout(mapReverseTimer.current);
  }

  lastPickerPoint.current = null;

  const selected = getSlotPlace(slot);

  const other = getSlotPlace(
    slot === "pickup" ? "delivery" : "pickup",
  );

  const target =
    selected?.point ||
    other?.point ||
    devicePoint;

  if (target) {
    animateMapTo(target);
    lastPickerPoint.current = target;
  }
}

function cancelMapPicker() {
  Keyboard.dismiss();

  // Invalidate any pending reverse-geocoding response.
  mapReverseSequence.current += 1;

  if (mapReverseTimer.current) {
    clearTimeout(mapReverseTimer.current);
    mapReverseTimer.current = null;
  }

  setMapPickerSlot(null);
  setMapAddress("");
  setMapReverseLoading(false);
}

  function commitLocation(
    slot: LocationSlot,
    place: RoutePlace,
  ) {
    if (!isLocationSlotEditable(slot)) return;
    if (!isValidPoint(place.point)) {
      showRouteError("Choose a valid location on the map.");
      return;
    }

    manuallySelected.current[slot] = place.source !== "gps";

    if (
      slot === initialLocationSlot &&
      place.source !== "gps"
    ) {
      initialLocationWasGps.current = false;
    }

    setSlotPlace(slot, place);
    setFocusedSlot(null);
    setMapPickerSlot(null);
    

    clearSearchState();

    setMapAddress("");
    setMapReverseLoading(false);
    mapReverseSequence.current += 1;

    if (mapReverseTimer.current) {
      clearTimeout(mapReverseTimer.current);
    }

    sessionTokens.current[slot] = createPlacesSessionToken();

    Keyboard.dismiss();
  }

  // When editing from Review, restore both selected places before GPS seeding.
  useEffect(() => {
    if (
  (!isReviewEdit && !isLiveTrackingEdit && !isRebookPrefill)||
  reviewEditApplied.current
) {
  return;
}
    const pickupPoint = { lat: Number(routeEditParams.pickupLat), lng: Number(routeEditParams.pickupLng) };
    const deliveryPoint = { lat: Number(routeEditParams.deliveryLat), lng: Number(routeEditParams.deliveryLng) };
    if (!isValidPoint(pickupPoint) || !isValidPoint(deliveryPoint)) {
      showRouteError("The saved route could not be restored. Please select both locations again.");
      return;
    }
    reviewEditApplied.current = true;
    hasSeededGps.current = true;
    initialLocationWasGps.current = false;
    manuallySelected.current.pickup = true;
    manuallySelected.current.delivery = true;
    setPickup(routePlaceFromAddress(routeEditParams.pickupLabel || "Pickup location", pickupPoint, "Pickup location", "recent"));
    setDelivery(routePlaceFromAddress(routeEditParams.deliveryLabel || "Drop-off location", deliveryPoint, "Drop-off location", "recent"));
    const parsedStops: Array<RoutePlace | null> = [];
    try {
      const rawStops: unknown = routeEditParams.routeStops
        ? JSON.parse(routeEditParams.routeStops)
        : [];
      if (Array.isArray(rawStops) && rawStops.length <= MAX_ROUTE_STOPS) {
        for (const rawStop of rawStops) {
          if (!rawStop || typeof rawStop !== "object") continue;
          const stop = rawStop as Record<string, unknown>;
          const point = {
            lat: Number(stop.latitude ?? stop.lat),
            lng: Number(stop.longitude ?? stop.lng),
          };
          const label = typeof stop.label === "string" ? stop.label.trim() : "";
          if (!label || !isValidPoint(point)) continue;
          parsedStops.push(routePlaceFromAddress(label, point, "Additional stop", "recent"));
        }
      }
    } catch {
      showRouteError("The saved additional stops could not be restored. Please review the route.");
    }
    const shouldRemoveStopOnOpen =
      isLiveTrackingEdit &&
      routeEditTarget === "stops" &&
      Number.isInteger(removeStopIndex) &&
      removeStopIndex >= completedStopsCount &&
      removeStopIndex >= 0 &&
      removeStopIndex < parsedStops.length;
    const editableStops = shouldRemoveStopOnOpen
      ? parsedStops.filter((_, index) => index !== removeStopIndex)
      : parsedStops;
    const shouldAddStop =
      isLiveTrackingEdit &&
      (routeEditTarget === "add_stop" || routeEditParams.addStopOnOpen === "1") &&
      editableStops.length < MAX_ROUTE_STOPS;
    setStops(shouldAddStop ? [...editableStops, null] : editableStops);
    parsedStops.forEach((_, index) => {
      const slot = STOP_LOCATION_SLOTS[index];
      if (slot) {
        manuallySelected.current[slot] = true;
        sessionTokens.current[slot] = createPlacesSessionToken();
      }
    });
    if (shouldAddStop) {
      const slot = STOP_LOCATION_SLOTS[editableStops.length];
      if (slot) {
        setFocusedSlot(slot);
        setSearchEnabled(false);
        setSearchText("");
      }
    } else if (
      isLiveTrackingEdit &&
      routeEditTarget === "stops" &&
      Number.isInteger(focusStopIndex) &&
      focusStopIndex >= completedStopsCount &&
      focusStopIndex >= 0 &&
      focusStopIndex < editableStops.length
    ) {
      setFocusedSlot(STOP_LOCATION_SLOTS[focusStopIndex]);
      setSearchEnabled(false);
      setSearchText("");
    }
    if (["bicycle", "motorbike", "vehicle"].includes(routeEditParams.transportType || "")) {
      setSelectedTransport(routeEditParams.transportType as TransportType);
    }
    setAccountMode(routeEditParams.accountMode === "business" ? "business" : "personal");
    setPaymentMethod(routeEditParams.servicePaymentMethod === "in_app" ? "in_app" : "cash");
  }, [isReviewEdit, isLiveTrackingEdit, routeEditParams]);

  // GPS seeds only the customer's own endpoint once.
  // Subsequent GPS updates move the blue user dot but never overwrite
  // a manually selected place.
  useEffect(() => {
    if (!isValidPoint(liveLocation.point)) return;

    setDevicePoint(liveLocation.point);
    searchBiasPoint.current = liveLocation.point;

    if (
      !hasSeededGps.current &&
      !manuallySelected.current[initialLocationSlot]
    ) {
      hasSeededGps.current = true;
      initialLocationWasGps.current = true;

      const fallback = "Current location";

      const place = routePlaceFromAddress(
        fallback,
        liveLocation.point,
        fallback,
        "gps",
      );

      setSlotPlace(initialLocationSlot, place);

      if (!hasInitialCamera.current && !mapPickerSlot) {
        hasInitialCamera.current = true;

        const region = toRegion(liveLocation.point);

        setMapRegion(region);
        mapRef.current?.animateToRegion(region, 450);
      }
    }
  }, [liveLocation.point, initialLocationSlot, mapPickerSlot]);
  // Replace the GPS fallback label with the resolved street address.
  // Keep the original GPS coordinates.
  useEffect(() => {
    const snapshot = liveLocation.snapshot;

    if (!snapshot || manuallySelected.current[initialLocationSlot]) {
      return;
    }

    const existing = getSlotPlace(initialLocationSlot);

    if (!existing || existing.source !== "gps") return;

    const parts = snapshot.label
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    const resolved: RoutePlace = {
      label: parts[0] || "Current location",
      subtitle: parts.slice(1, 4).join(", "),
      fullAddress: snapshot.label,
      point: existing.point,
      source: "gps",
    };

    setSlotPlace(initialLocationSlot, resolved);
  }, [liveLocation.snapshot, initialLocationSlot]);

  // Load previous pickup and destination places for the recent-places panel.
  useEffect(() => {
    let active = true;

    dispatchGet<{ errands: ErrandHistoryItem[] }>("errands")
      .then((result) => {
        if (active) {
          setHistory(result.errands || []);
        }
      })
      .catch(() => {
        if (active) {
          setHistory([]);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Google Places autocomplete.
  // Typing is only a query. It never commits a location by itself.
useEffect(() => {
  const query = searchText.trim();
  const slot = focusedSlot;
  const sequence = ++searchSequence.current;

  let active = true;

  // Suggestions begin at two characters.
  // Clear them only when search is closed or below two characters.
  if (!slot || !searchEnabled || query.length < 2) {
    setSuggestions([]);
    return;
  }

  const timer = setTimeout(async () => {
    try {
      const bias =
        getSlotPlace(slot)?.point ||
        searchBiasPoint.current;

      const result = await locationGet<{
        suggestions: PlaceSuggestion[];
      }>({
        action: "suggest",
        q: query,
        sessionToken: sessionTokens.current[slot],
        ...(bias
          ? {
              lat: String(bias.lat),
              lng: String(bias.lng),
            }
          : {}),
      });

      const nextSuggestions = Array.isArray(result.suggestions)
        ? result.suggestions
        : [];

      // Replace the visible list only when a newer search
      // returns actual suggestions.
      if (
        active &&
        sequence === searchSequence.current &&
        nextSuggestions.length > 0
      ) {
        setSuggestions(nextSuggestions);
      }
    } catch {
      if (
        active &&
        sequence === searchSequence.current
      ) {
        // Keep the previous suggestions visible.
        showRouteError(
          "Location search is temporarily unavailable. You can choose the point directly on the map.",
        );
      }
    }
  }, 260);

  return () => {
    active = false;
    clearTimeout(timer);
  };
}, [searchText, searchEnabled, focusedSlot]);
     

  async function resolveSuggestion(
    suggestion: PlaceSuggestion,
  ) {
    const slot = focusedSlot;

    if (!slot || resolvingId) return;

    const placeId = suggestion.placeId || suggestion.id;

    if (!placeId) return;

    setResolvingId(suggestion.id);
   
    try {
      const result = await locationGet<{
        point: GeoPoint;
        label: string;
      }>({
        action: "resolve",
        placeId,
        sessionToken: sessionTokens.current[slot],
      });

      if (!isValidPoint(result.point)) {
        throw new Error("Invalid selected place coordinates");
      }

      // Use the selected Google Place coordinates.
      // Never replace a manual search result with device GPS.
      const address =
        suggestion.fullAddress?.trim() ||
        [suggestion.label, suggestion.subtitle]
          .filter(Boolean)
          .join(", ") ||
        result.label?.trim() ||
        suggestion.label;

      const place = routePlaceFromAddress(
        address,
        result.point,
        suggestion.label || "Selected location",
        "search",
      );

      place.placeId = placeId;

      commitLocation(slot, place);
    } catch {
      showRouteError(
        "That place could not be selected. Try another suggestion or choose it on the map.",
      );

      setResolvingId("");
    }
  }

function handleSearchChange(value: string) {
  setSearchText(value);
  setSearchEnabled(true);
  
}
  

function clearLocation(slot: LocationSlot) {
  // Clear the search text without changing the confirmed route.
  setFocusedSlot(slot);
  setMapPickerSlot(null);

  setSearchText("");
  setSearchEnabled(false);
  setSuggestions([]);
  setMapAddress("");
  
}
  // When no location input is focused, map movement is only map movement.
  // When a field is focused, the centre pin selects a point for that field.
  function handleMapRegionChangeComplete(region: Region) {
    setMapRegion(region);

    if (!mapPickerSlot) return;
    const point = pointFromRegion(region);
    const previous = lastPickerPoint.current;

    if (
      previous &&
      nearlySamePoint(previous, point)
    ) {
      return;
    }

    lastPickerPoint.current = point;

    setMapAddress("");
    setMapReverseLoading(true);

    if (mapReverseTimer.current) {
      clearTimeout(mapReverseTimer.current);
    }

    const sequence = ++mapReverseSequence.current;

    mapReverseTimer.current = setTimeout(async () => {
      try {
        const result = await locationGet<{
          point: GeoPoint;
          label: string;
        }>({
          action: "reverse",
          lat: String(point.lat),
          lng: String(point.lng),
        });

        if (sequence !== mapReverseSequence.current) return;

        setMapAddress(
          isReadableAddress(result.label)
            ? result.label.trim()
            : "Pinned map location",
        );
      } catch {
        if (sequence === mapReverseSequence.current) {
          setMapAddress("Pinned map location");
        }
      } finally {
        if (sequence === mapReverseSequence.current) {
          setMapReverseLoading(false);
        }
      }
    }, 420);
  }

  async function confirmMapPoint() {
   const slot = mapPickerSlot;
    const point = pointFromRegion(mapRegion);

    if (!slot || !isValidPoint(point)) return;

    Keyboard.dismiss();
    setMapReverseLoading(true);
    

    let address = mapAddress.trim();

    if (!isReadableAddress(address)) {
      try {
        const result = await locationGet<{
          point: GeoPoint;
          label: string;
        }>({
          action: "reverse",
          lat: String(point.lat),
          lng: String(point.lng),
        });

        if (isReadableAddress(result.label)) {
          address = result.label.trim();
        }
      } catch {
        // Coordinates remain valid if address lookup fails.
      }
    }

    if (!isReadableAddress(address)) {
      address = `Pinned location (${point.lat.toFixed(5)}, ${point.lng.toFixed(5)})`;
    }

    const place = routePlaceFromAddress(
      address,
      point,
      slot === "pickup"
        ? "Pickup location"
        : slot === "delivery"
          ? "Drop-off location"
          : `Stop ${(stopIndexForSlot(slot) ?? 0) + 1}`,
      "map",
    );

    setMapReverseLoading(false);
    mapReverseSequence.current += 1;

    if (mapReverseTimer.current) {
      clearTimeout(mapReverseTimer.current);
    }

    lastPickerPoint.current = null;

    commitLocation(slot, place);
  }

  async function recenterMap() {
    setMapLoading(true);
   

    try {
      const permission =
        await Location.getForegroundPermissionsAsync();

      if (!permission.granted) {
        showRouteError(
          "Allow location access in your device settings to recenter the map.",
        );
        return;
      }

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      const point = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };

      setDevicePoint(point);

      if (mapPickerSlot) {
        animateMapTo(point);
        lastPickerPoint.current = point;
        setMapAddress("");
      } else if (canShowRoute && pickup && delivery) {
        mapRef.current?.fitToCoordinates(
          [
            pickup,
            ...stops.filter((place): place is RoutePlace => Boolean(place)),
            delivery,
          ].map((place) => ({
            latitude: place.point.lat,
            longitude: place.point.lng,
          })),
          {
            edgePadding: {
              top: 65,
              right: 50,
              bottom: 65,
              left: 50,
            },
            animated: true,
          },
        );
      } else {
        animateMapTo(point, 0.018);
      }
    } catch {
      showRouteError(
        "Your current location could not be read. You can still choose a point on the map.",
      );
    } finally {
      setMapLoading(false);
    }
  }

  // Recalculate road distance and transport prices across the full ordered route.
  useEffect(() => {
    if (
      !pickup ||
      !delivery ||
      !isValidPoint(pickup.point) ||
      !isValidPoint(delivery.point) ||
      !stopsAreComplete
    ) {
      routeSequence.current += 1;
      setRoadRoute(null);
      setRouteLoading(false);
      setRouteUnavailable(false);
      setQuotes([]);
      setQuotesLoading(false);
      setQuotesUnavailable(false);
      return;
    }

    let active = true;
    const sequence = ++routeSequence.current;
    setRouteLoading(true);
    setQuotesLoading(true);
    setRouteUnavailable(false);
    setQuotesUnavailable(false);
    setRoadRoute(null);
    setQuotes([]);

    const coordinates = {
      pickupLat: String(pickup.point.lat),
      pickupLng: String(pickup.point.lng),
      destinationLat: String(delivery.point.lat),
      destinationLng: String(delivery.point.lng),
      stops: routeStopsJson,
      itemSize: isLiveTrackingEdit ? routeEditParams.itemSize || "none" : "none",
      itemBudgetAmount: isLiveTrackingEdit ? routeEditParams.itemBudgetAmount || "0" : "0",
    };

    dispatchGet<TransportQuotesResponse>("transportQuotes", {
      category: isLiveTrackingEdit ? "pickup_delivery" : serviceCategory,
      ...coordinates,
      priority: isLiveTrackingEdit ? routeEditParams.priority || "standard" : "standard",
    })
      .then((result) => {
        if (!active || sequence !== routeSequence.current) return;
        const nextQuotes = Array.isArray(result.quotes) ? result.quotes : [];
        setQuotes(nextQuotes);
        setRoadRoute(result.route ? {
          distanceKm: Number(result.route.distanceKm),
          distanceMeters: Number(result.route.distanceMeters),
          durationSeconds: Number(result.route.durationSeconds),
          coordinates: Array.isArray(result.route.coordinates)
            ? result.route.coordinates
            : [],
        } : null);
        setSelectedTransport((current) => {
          if (current && nextQuotes.some((quote) =>
            quote.transportType === current &&
            quote.available &&
            quote.amount !== null
          )) return current;
          if (isLiveTrackingEdit && routeEditParams.transportType &&
              ["bicycle", "motorbike", "vehicle"].includes(routeEditParams.transportType)) {
            return routeEditParams.transportType as TransportType;
          }
          return null;
        });
        setRouteUnavailable(false);
        setQuotesUnavailable(false);
      })
      .catch(() => {
        if (!active || sequence !== routeSequence.current) return;
        setRoadRoute(null);
        setQuotes([]);
        setRouteUnavailable(true);
        setQuotesUnavailable(true);
      })
      .finally(() => {
        if (active && sequence === routeSequence.current) {
          setRouteLoading(false);
          setQuotesLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [
    pickup?.point.lat,
    pickup?.point.lng,
    delivery?.point.lat,
    delivery?.point.lng,
    stopsAreComplete,
    routeStopsJson,
    isLiveTrackingEdit,
    routeEditParams.transportType,
    serviceCategory,
  ]);

  // Automatically frame confirmed stops and the road route.
  // Panning the overview map does not change either selected location.
  useEffect(() => {
    if (!mapReady || mapPickerSlot) return;

    if (roadRoute?.coordinates?.length) {
      const coordinates = roadRoute.coordinates.map(
        ([latitude, longitude]) => ({
          latitude,
          longitude,
        }),
      );

      mapRef.current?.fitToCoordinates(coordinates, {
        edgePadding: {
          top: 70,
          right: 55,
          bottom: 70,
          left: 55,
        },
        animated: true,
      });

      return;
    }

    if (pickup && delivery) {
      const routePoints = [
        pickup,
        ...stops.filter((place): place is RoutePlace => Boolean(place)),
        delivery,
      ].map((place) => ({
        latitude: place.point.lat,
        longitude: place.point.lng,
      }));
      mapRef.current?.fitToCoordinates(
        routePoints,
        {
          edgePadding: {
            top: 70,
            right: 55,
            bottom: 70,
            left: 55,
          },
          animated: true,
        },
      );

      return;
    }

    const onlyPlace =
      pickup ||
      delivery ||
      (devicePoint ? { point: devicePoint } : null);

    if (onlyPlace?.point) {
      animateMapTo(onlyPlace.point, 0.018);
    }
  }, [
    mapReady,
    mapPickerSlot,
    pickup?.point.lat,
    pickup?.point.lng,
    delivery?.point.lat,
    delivery?.point.lng,
    routeStopsJson,
    roadRoute,
  ]);

// Enter map-picker mode only when the map icon is tapped.
useEffect(() => {
  if (!mapPickerSlot) {
    lastPickerPoint.current = null;

    setMapAddress("");
    setMapReverseLoading(false);

    mapReverseSequence.current += 1;

    if (mapReverseTimer.current) {
      clearTimeout(mapReverseTimer.current);
    }

    return;
  }

  const selected = getSlotPlace(mapPickerSlot);

  const other = getSlotPlace(
    mapPickerSlot === "pickup" ? "delivery" : "pickup",
  );

  const target =
    selected?.point ||
    other?.point ||
    devicePoint;

  if (target) {
    animateMapTo(target);
    lastPickerPoint.current = target;
    setMapAddress(selected?.fullAddress || "");
  }
}, [mapPickerSlot]);

  function selectRecentPlace(place: RoutePlace) {
    const target =
      focusedSlot ||
      (initialLocationSlot === "pickup"
        ? "delivery"
        : "pickup");

    commitLocation(target, {
      ...place,
      source: "recent",
    });
  }

    function swapLocations() {
    if (!canSwapLocations || !pickup || !delivery) return;

    const previousPickup = pickup;
    const previousDelivery = delivery;

    setPickup(previousDelivery);
    setDelivery(previousPickup);

    manuallySelected.current.pickup =
      previousDelivery.source !== "gps";

    manuallySelected.current.delivery =
      previousPickup.source !== "gps";

    initialLocationWasGps.current = false;

    setFocusedSlot(null);
    setMapPickerSlot(null);
    clearSearchState();
  

    Keyboard.dismiss();
  }

  function selectTransport(type: TransportType) {
    if (isLiveTrackingEdit) return;
    const quote = quotes.find(
      (item) => item.transportType === type,
    );

    if (
      !quote?.available ||
      quote.amount === null ||
      !Number.isFinite(Number(quote.amount))
    ) {
      return;
    }

    setSelectedTransport(type);
   
  }


async function continueWithRoute() {
  if (continuing) return;

  if (
    !pickup ||
    !delivery ||
    !isValidPoint(pickup.point) ||
    !isValidPoint(delivery.point) ||
    !stopsAreComplete
  ) {
    showRouteError(
      "Choose pickup, every additional stop and drop-off before continuing.",
    );
    return;
  }

  if (quotesLoading) {
    showRouteError(
      "Your transport prices are still being calculated.",
    );
    return;
  }

  if (
    !selectedTransport ||
    !selectedQuote ||
    selectedQuote.amount === null
  ) {
    showRouteError(
      "Select an available transport option before continuing.",
    );
    return;
  }

  if (
    isLiveTrackingEdit &&
    routeEditParams.transportType &&
    selectedTransport !== routeEditParams.transportType
  ) {
    showRouteError("The transport option cannot be changed after your Runner accepts the delivery.");
    return;
  }

  setContinuing(true);
  Keyboard.dismiss();

  const currentLocationSlot =
    initialLocationWasGps.current &&
    !manuallySelected.current[initialLocationSlot]
      ? initialLocationSlot === "pickup"
        ? "pickup"
        : "destination"
      : "";

  const routeUpdate = {
    pickupLat: formatCoordinate(pickup.point.lat),
    pickupLng: formatCoordinate(pickup.point.lng),
    pickupLabel: pickup.fullAddress || pickup.label,
    deliveryLat: formatCoordinate(delivery.point.lat),
    deliveryLng: formatCoordinate(delivery.point.lng),
    deliveryLabel: delivery.fullAddress || delivery.label,
    transportType: selectedTransport,
    transportFareAmount: String(selectedQuote.amount),
    routeDistanceKm: String(roadRoute?.distanceKm ?? ""),
    routeDurationSeconds: String(roadRoute?.durationSeconds ?? ""),
    routeStops: routeStopsPayload,
    serviceFeeAmount: String(
      selectedQuote.serviceFeeAmount ?? selectedQuote.amount,
    ),
    accountMode,
    servicePaymentMethod: paymentMethod,
  };

  if (isReviewEdit) {
    savePickupDeliveryRouteUpdate(mode, routeUpdate);
    router.back();
    return;
  }

   if (isLiveTrackingEdit) {
    const errandId =
      typeof routeEditParams.errandId === "string"
        ? routeEditParams.errandId
        : "";

    if (!errandId) {
      showRouteError(
        "The delivery could not be identified. Go back and try again.",
      );
      setContinuing(false);
      return;
    }

    const previousFareRaw =
      routeEditParams.serviceFeeAmount?.trim() ||
      routeEditParams.transportFareAmount?.trim() ||
      "";

    const previousFareValue = previousFareRaw
      ? Number(previousFareRaw)
      : NaN;

    const previousFare = Number.isFinite(previousFareValue)
      ? previousFareValue
      : null;

    const updatedFare = Number(
      selectedQuote.serviceFeeAmount ?? selectedQuote.amount,
    );

    const formatFare = (amount: number) =>
      `KES ${Math.round(amount).toLocaleString("en-KE")}`;

    const fareDifference =
      previousFare === null
        ? null
        : Math.round(updatedFare - previousFare);

    const currentTransportLabel =
      TRANSPORT_OPTIONS.find(
        (option) => option.type === routeEditParams.transportType,
      )?.title ?? "Current transport";

    showOverlay({
      type: "confirmation",
      title: "Review updated price",
      message:
        "Your route has changed. Review the recalculated customer price before applying these changes.",

      showState: false,

      children: (
        <View
          style={{
            gap: spacing.md,
            padding: spacing.md,
            backgroundColor: colors.surface,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: spacing.lg,
          }}
        >
          <View style={{ gap: spacing.xs }}>
            <Text
              style={{
                color: colors.textMuted,
                fontSize: 11,
                fontWeight: "800",
              }}
            >
              TRANSPORT
            </Text>
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>
              {currentTransportLabel}
            </Text>
            <Text style={common.subtitle}>
              Your accepted transport option will remain unchanged.
            </Text>
          </View>

          <View
            style={{
              height: 1,
              backgroundColor: colors.border,
            }}
          />

          {/* PREVIOUS FARE */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text style={common.subtitle}>
              Previous fare
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 15,
                fontWeight: "700",
                fontVariant: ["tabular-nums"],
              }}
            >
              {previousFare !== null
                ? formatFare(previousFare)
                : "Unavailable"}
            </Text>
          </View>

          {/* NEW FARE */}
          <View
            style={{
              gap: spacing.xs,
            }}
          >
            <Text
              style={{
                color: colors.textMuted,
                fontSize: 11,
                fontWeight: "800",
              }}
            >
              UPDATED CUSTOMER PRICE
            </Text>

            <Text
              style={{
                color: colors.text,
                fontSize: 29,
                fontWeight: "900",
                fontVariant: ["tabular-nums"],
              }}
            >
              {formatFare(updatedFare)}
            </Text>
          </View>

          {/* PRICE DIFFERENCE */}
          <View
            style={{
              padding: spacing.sm,
              borderRadius: spacing.md,
              backgroundColor:
                fareDifference === null
                  ? colors.blueSoft
                  : fareDifference > 0
                    ? colors.warningSoft
                    : colors.successSoft,
            }}
          >
            <Text
              style={{
                color:
                  fareDifference === null
                    ? colors.blue
                    : fareDifference > 0
                      ? colors.warning
                      : colors.success,
                fontSize: 13,
                fontWeight: "800",
              }}
            >
              {fareDifference === null
                ? "Previous fare unavailable"
                : fareDifference > 0
                  ? `Fare increases by ${formatFare(fareDifference)}`
                  : fareDifference < 0
                    ? `Fare decreases by ${formatFare(Math.abs(fareDifference))}`
                    : "No change in transport fare"}
            </Text>
          </View>
        </View>
      ),

      primaryAction: {
        label: "Accept new price",
        onClick: async () => {
          hideOverlay();
          try {
            const saved = await apiRequest<{
              routeApplied?: boolean;
              pendingRouteChange?: {
                id?: string;
                status?: string;
                requiresRunnerApproval?: boolean;
                requiresPayment?: boolean;
                additionalPaymentAmount?: number;
              };
              errand?: {
                service_fee_amount?: number | string | null;
                transport_fare_amount?: number | string | null;
              };
            }>(
              `/api/customer/errands/${encodeURIComponent(errandId)}/route`,
              {
                method: "PATCH",
                body: {
                  pickupLat: routeUpdate.pickupLat,
                  pickupLng: routeUpdate.pickupLng,
                  pickupLabel: routeUpdate.pickupLabel,
                  deliveryLat: routeUpdate.deliveryLat,
                  deliveryLng: routeUpdate.deliveryLng,
                  deliveryLabel: routeUpdate.deliveryLabel,
                  routeStops: routeUpdate.routeStops,
                  editTarget: routeEditTarget,
                },
              },
            );

            if (saved.routeApplied === true) {
              saveLiveTrackingRouteUpdate(errandId, {
                ...routeUpdate,
                transportFareAmount: String(
                  saved.errand?.transport_fare_amount ?? selectedQuote.amount,
                ),
                serviceFeeAmount: String(
                  saved.errand?.service_fee_amount ?? updatedFare,
                ),
              });
            }
            // Pending proposals must not be shown as an active route locally.
            // Tracking reloads the canonical Customer errand on focus.
            router.back();
          } catch (cause) {
            showRouteError(
              cause instanceof Error
                ? cause.message
                : "The route could not be updated. Please try again.",
            );
            setContinuing(false);
          }
        },
      },

      secondaryAction: {
        label: "Keep editing",
        onClick: () => {
          hideOverlay();
          setContinuing(false);
        },
      },

      onDismiss: () => {
        setContinuing(false);
      },
    });

    return;
  }

  try {
    router.push({
      pathname: serviceCategory === "shopping"
        ? "/(app)/services/shop-intake"
        : mode === "send"
          ? "/(app)/services/pickup-send"
          : "/(app)/services/pickup-receive",

      params: {
        pickupLat: formatCoordinate(pickup.point.lat),
        pickupLng: formatCoordinate(pickup.point.lng),
        pickupLabel: pickup.fullAddress || pickup.label,
        pickupPlaceId: pickup.placeId || "",

        deliveryLat: formatCoordinate(delivery.point.lat),
        deliveryLng: formatCoordinate(delivery.point.lng),
        deliveryLabel: delivery.fullAddress || delivery.label,
        deliveryPlaceId: delivery.placeId || "",
        routeStops: JSON.stringify(routeStopsPayload),

        currentLocationSlot,

        transportType: selectedTransport,
        transportFareAmount: String(selectedQuote.amount),

        routeDistanceKm: String(
          roadRoute?.distanceKm ?? "",
        ),

        routeDurationSeconds: String(
          roadRoute?.durationSeconds ?? "",
        ),

        accountMode,
        servicePaymentMethod: paymentMethod,
      },
    } as never);
  } catch {
    showRouteError(
      "We couldn't open the delivery review screen. Please try again.",
    );

    setContinuing(false);
  }
}


  function renderLocationField(
    slot: LocationSlot,
    place: RoutePlace | null,
  ) {
    const isPickup = slot === "pickup";
    const isDelivery = slot === "delivery";
    const stopIndex = stopIndexForSlot(slot);
    const locationName = isPickup
      ? "pickup"
      : isDelivery
        ? "drop-off"
        : `stop ${(stopIndex ?? 0) + 1}`;
    const active = focusedSlot === slot;
    const editable = isLocationSlotEditable(slot);

    const value = active
      ? searchText
      : place?.label || "";

    const placeholder = active
      ? isPickup
        ? "Search pickup location"
        : isDelivery
          ? "Search drop-off location"
          : `Search stop ${(stopIndex ?? 0) + 1}`
      : place?.label ||
        (slot === initialLocationSlot
          ? "Current location"
          : isPickup
            ? "Choose pickup location"
            : isDelivery
              ? "Choose drop-off location"
              : `Choose stop ${(stopIndex ?? 0) + 1}`);

    return (
      <View
        style={[
          styles.locationRow,
            {
            backgroundColor: isDark
                ? "rgba(18,31,48,0.82)"
                : "rgba(255,255,255,0.82)",
            borderColor: active
                ? colors.blue
                : colors.border,
            },
      ]}
      >
        <View
          style={[
            styles.locationIcon,
            {
              backgroundColor: isPickup
                ? colors.blueSoft
                : colors.warningSoft,
            },
          ]}
        >
          <Ionicons
            name={
              isPickup
                ? "radio-button-on"
                : isDelivery
                  ? "location"
                  : "flag-outline"
            }
            size={18}
            color={isPickup ? colors.blue : colors.amber}
          />
        </View>

        <View style={styles.locationText}>
          <Text
            style={common.eyebrow}
          >
            {isPickup ? "PICKUP" : isDelivery ? "DROP-OFF" : `STOP ${(stopIndex ?? 0) + 1}`}
          </Text>

          <TextInput
            ref={(ref) => {
              inputRefs.current[slot] = ref;
            }}
            value={value}
            editable={editable}
            onFocus={() => focusLocationInput(slot)}
            onChangeText={handleSearchChange}
            placeholder={placeholder}
            placeholderTextColor={colors.textMuted}
            autoCorrect={false}
            autoCapitalize="words"
            selectTextOnFocus
            returnKeyType="search"
            blurOnSubmit={false}
            style={[
              styles.locationInput,
              { color: colors.text },
            ]}
          />

          {!active && place?.subtitle ? (
            <Text
              numberOfLines={1}
              style={[
                styles.locationSubtitle,
                { color: colors.textMuted },
              ]}
            >
              {place.subtitle}
            </Text>
          ) : null}
        </View>

        {editable && active && value.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Clear ${locationName} location`}
            onPress={() => clearLocation(slot)}
            hitSlop={8}
            style={[
              styles.clearButton,
              { backgroundColor: colors.surface },
            ]}
          >
            <Ionicons
              name="close-circle"
              size={20}
              color={colors.textMuted}
            />
          </Pressable>
        ) : null}

        {editable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Choose ${locationName} on map`}
         onPress={() => openMapPicker(slot)}
          style={[
            styles.mapButton,
            {
              backgroundColor: active
                ? colors.blue
                : colors.surface,
            },
          ]}
        >
<View style={styles.mapPickerIcon}>
  <Ionicons
    name="map-outline"
    size={20}
    color={
      active
        ? common.primaryButtonText.color
        : colors.blue
    }
  />

  <MaterialCommunityIcons
    name="map-marker"
    size={13}
    color={
      active
        ? common.primaryButtonText.color
        : colors.amber
    }
    style={styles.mapPickerPinOverlay}
  />
</View>
        </Pressable>
        ) : null}
      </View>
    );
  }

  function renderSuggestion(item: PlaceSuggestion) {
  const resolving = resolvingId === item.id;

const titleParts = getSuggestionTextParts(
  item.label,
  item.labelMatches,
  searchText,
);

const subtitleParts = getSuggestionTextParts(
  item.subtitle,
  item.subtitleMatches,
  searchText,
);

  return (
    <Pressable
      key={item.id}
      accessibilityRole="button"
      disabled={Boolean(resolvingId)}
      onPress={() => void resolveSuggestion(item)}
      style={[
        styles.suggestionRow,
        { borderBottomColor: colors.border },
      ]}
    >
      <View
        style={[
          styles.suggestionIcon,
          { backgroundColor: colors.blueSoft },
        ]}
      >
        {resolving ? (
          <ActivityIndicator
            size="small"
            color={colors.blue}
          />
        ) : (
          <MaterialCommunityIcons
            name={getSuggestionIcon(item.types)}
            size={25}
            color={colors.blue}
          />
        )}
      </View>

      <View style={styles.suggestionText}>
        <Text
          numberOfLines={2}
          style={[
            styles.suggestionTitle,
            { color: colors.text },
          ]}
        >
          {titleParts.map((part, index) => (
            <Text
              key={`title-${index}`}
              style={
                part.matched
                  ? {
                      color: colors.blue,
                      fontWeight: "900",
                    }
                  : undefined
              }
            >
              {part.text}
            </Text>
          ))}
        </Text>

        {item.subtitle ? (
          <Text
            numberOfLines={2}
            style={[
              styles.suggestionSubtitle,
              { color: colors.textMuted },
            ]}
          >
            {subtitleParts.map((part, index) => (
              <Text
                key={`subtitle-${index}`}
                style={
                  part.matched
                    ? {
                        color: colors.blue,
                        fontWeight: "900",
                      }
                    : undefined
                }
              >
                {part.text}
              </Text>
            ))}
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

  function renderRecentPlace(
    place: RoutePlace,
    index: number,
  ) {
    return (
      <Pressable
        key={`${place.point.lat}-${place.point.lng}-${index}`}
        accessibilityRole="button"
        onPress={() => selectRecentPlace(place)}
        style={[
          styles.recentRow,
          { borderBottomColor: colors.border },
        ]}
      >
        <View
          style={[
            styles.recentIcon,
            { backgroundColor: colors.surface },
          ]}
        >
          <Ionicons
            name="time-outline"
            size={17}
            color={colors.textMuted}
          />
        </View>

        <Text
          numberOfLines={2}
          style={[
            styles.suggestionTitle,
            styles.recentText,
            { color: colors.text },
          ]}
        >
          {place.label}
        </Text>

        <Ionicons
          name="arrow-up-left-box"
          size={17}
          color={colors.textMuted}
        />
      </Pressable>
    );
  }

function renderTransportOption(
  option: (typeof TRANSPORT_OPTIONS)[number],
) {
  const quote = quotes.find(
    (item) => item.transportType === option.type,
  );

  const available = Boolean(
    quote?.available &&
      quote.amount !== null &&
      Number.isFinite(Number(quote.amount)),
  );

  const selected = selectedTransport === option.type;
  const displayAmount =
    isLiveTrackingEdit && quote?.serviceFeeAmount != null
      ? Number(quote.serviceFeeAmount)
      : Number(quote?.amount);

  const tripLabel = roadRoute
    ? `Trip · ${formatDuration(roadRoute.durationSeconds)}`
    : routeLoading
      ? "Calculating trip time…"
      : "Trip duration unavailable";

  return (
    <Pressable
      key={option.type}
      accessibilityRole="radio"
      accessibilityLabel={`${option.title}, ${
        available ? formatKes(displayAmount) : "Unavailable"
      }`}
      accessibilityState={{
        checked: selected,
        disabled: !available || quotesLoading,
      }}
      disabled={!available || quotesLoading || isLiveTrackingEdit}
      onPress={() => selectTransport(option.type)}
      style={[
        styles.transportCard,
        {
          backgroundColor: selected
            ? colors.blueSoft
            : colors.surfaceElevated,
          borderColor: selected
            ? colors.blue
            : colors.border,
          opacity: available ? 1 : 0.55,
        },
      ]}
    >
      <Image
        source={option.image}
        resizeMode="contain"
        style={styles.transportImage}
      />

      <View style={styles.transportCopy}>
        <Text
          style={[
            styles.transportPrice,
            { color: colors.text },
          ]}
        >
          {quotesLoading
            ? "Calculating…"
            : available
              ? formatKes(displayAmount)
              : "Unavailable"}
        </Text>

        <Text
          style={[
            styles.transportSubline,
            { color: colors.textMuted },
          ]}
        >
          {tripLabel}
        </Text>
      </View>

      <View style={styles.transportSelection}>
        <Ionicons
          name={
            selected
              ? "checkmark-circle"
              : "ellipse-outline"
          }
          size={23}
          color={
            selected
              ? colors.blue
              : colors.textMuted
          }
        />
      </View>
    </Pressable>
  );
}

  const routeLine =
    roadRoute?.coordinates?.map(
      ([latitude, longitude]) => ({
        latitude,
        longitude,
      }),
    ) ?? [];

  const pickerPinColor =
    mapPickerSlot === "pickup"
      ? colors.blue
      : colors.amber;

  const continueEnabled = Boolean(
    canShowRoute &&
      selectedTransport &&
      selectedQuote &&
      !quotesLoading &&
      !continuing,
  );

  return (
    <SafeAreaView
      edges={["top", "left", "right", "bottom"]}
style={[
  common.screen,
  styles.safeRoot,
  { backgroundColor: colors.paper },
]}
    >
      <StatusBar
        barStyle={
          isDark
            ? "light-content"
            : "dark-content"
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={
          Platform.OS === "ios"
            ? "padding"
            : "height"
        }
        keyboardVerticalOffset={0}
      >
        <View style={styles.screen}>
          {/* Full-screen map canvas. */}
          <MapView
            ref={mapRef}
            provider={PROVIDER_GOOGLE}
            style={StyleSheet.absoluteFill}
            initialRegion={mapRegion}
            customMapStyle={
              isDark
                ? DARK_MAP_STYLE
                : LIGHT_MAP_STYLE
            }
            mapType="standard"
            showsCompass={false}
            showsMyLocationButton={false}
            showsUserLocation={Boolean(devicePoint)}
            showsBuildings
            toolbarEnabled={false}
            rotateEnabled={false}
            pitchEnabled={false}
            onMapReady={() => setMapReady(true)}
            onRegionChangeComplete={
              handleMapRegionChangeComplete
            }
          >
            {!mapPickerSlot && routeLine.length > 1 ? (
              <Polyline
                coordinates={routeLine}
                strokeColor={colors.blue}
                strokeWidth={5}
                lineCap="round"
                lineJoin="round"
              />
            ) : null}

            {!mapPickerSlot && pickup ? (
              <Marker
                coordinate={{
                  latitude: pickup.point.lat,
                  longitude: pickup.point.lng,
                }}
                title="Pickup"
                description={pickup.fullAddress}
                pinColor={colors.blue}
              />
            ) : null}

            {!mapPickerSlot ? stops.map((place, index) => place ? (
              <Marker
                key={`route-stop-${index}`}
                coordinate={{
                  latitude: place.point.lat,
                  longitude: place.point.lng,
                }}
                title={`Stop ${index + 1}`}
                description={place.fullAddress}
                pinColor={colors.amber}
              />
            ) : null) : null}

            {!mapPickerSlot && delivery ? (
              <Marker
                coordinate={{
                  latitude: delivery.point.lat,
                  longitude: delivery.point.lng,
                }}
                title="Drop-off"
                description={delivery.fullAddress}
                pinColor={colors.amber}
              />
            ) : null}
          </MapView>

          {mapPickerSlot ? (
            <View
              pointerEvents="none"
              style={styles.fixedPin}
            >
              <Ionicons
                name="location"
                size={45}
                color={pickerPinColor}
              />
              <View
                style={[
                  styles.pinShadow,
                  { backgroundColor: colors.text },
                ]}
              />
            </View>
          ) : null}

          
          {/* Pickup, ordered additional stops and drop-off controls */}
          <ScrollView
            style={styles.topControls}
            contentContainerStyle={{ paddingBottom: themeSpacing.sm }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={stops.length > 2}
          >
            <View style={styles.topRow}>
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
                    backgroundColor: isDark
                      ? "rgba(18,31,48,0.82)"
                      : "rgba(255,255,255,0.82)",
                    borderColor: colors.border,
                  },
                ]}
              >
                <Ionicons name="arrow-back" size={20} color={colors.text} />
              </Pressable>
              <View style={styles.pickupTopRow}>
                {renderLocationField("pickup", pickup)}
              </View>
            </View>

            {stops.map((place, index) => {
              const slot = STOP_LOCATION_SLOTS[index];
              if (!slot) return null;
              return (
                <View
                  key={slot}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginLeft: 48,
                    paddingRight: 2,
                    gap: themeSpacing.xs,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    {renderLocationField(slot, place)}
                  </View>
                  {canRemoveStops &&
                    (!isLiveTrackingEdit || index >= completedStopsCount) ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove stop ${index + 1}`}
                    onPress={() => removeStop(index)}
                    style={{
                      width: 30,
                      height: 30,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: 15,
                      backgroundColor: colors.surfaceElevated,
                    }}
                  >
                    <Ionicons name="close-circle" size={20} color={colors.textMuted} />
                  </Pressable>
                  ) : null}
                </View>
              );
            })}

            {stops.length < MAX_ROUTE_STOPS && canEditLiveRoute && canAddStops ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add stop"
                onPress={addStop}
                style={{
                  minHeight: 34,
                  flexDirection: "row",
                  alignItems: "center",
                  alignSelf: "flex-start",
                  marginLeft: 48,
                  paddingHorizontal: themeSpacing.sm,
                  gap: themeSpacing.xs,
                }}
              >
                <Ionicons name="add-circle-outline" size={17} color={colors.blue} />
                <Text style={{ color: colors.blue, fontSize: 13, fontWeight: "800" }}>
                  Add stop
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>
                  ({stops.length}/{MAX_ROUTE_STOPS})
                </Text>
              </Pressable>
            ) : null}

            <View style={styles.dropoffRow}>
              {renderLocationField("delivery", delivery)}
            </View>

            {canSwapLocations ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Swap pickup and drop-off"
              onPress={swapLocations}
              style={{
                minHeight: 32,
                alignSelf: "flex-end",
                flexDirection: "row",
                alignItems: "center",
                gap: themeSpacing.xs,
                paddingHorizontal: themeSpacing.sm,
              }}
            >
              <Ionicons name="swap-vertical" size={17} color={colors.blue} />
              <Text style={{ color: colors.blue, fontSize: 12, fontWeight: "800" }}>
                Swap
              </Text>
            </Pressable>
            ) : null}
          </ScrollView>

{/* Google Places suggestions */}
{focusedSlot &&
searchEnabled &&
searchText.trim().length >= 2 &&
suggestions.length > 0 ? (
  <View
    style={[
      styles.suggestionCard,
      {
        backgroundColor: colors.surfaceElevated,
        borderColor: colors.border,
      },
    ]}
  >
    <ScrollView
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      style={styles.suggestionList}
    >
      {suggestions.slice(0, 5).map(renderSuggestion)}
    </ScrollView>
  </View>
) : null}

          {/* Route information and map controls sit above the lower panel. */}
          {!mapPickerSlot && canShowRoute ? (
            <View
              style={[
                styles.mapOverviewChip,
                {
                  bottom: panelHeight + themeSpacing.md,
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.border,
                },
              ]}
            >
              <Ionicons
                name="navigate-outline"
                size={15}
                color={colors.blue}
              />

              <Text
                style={[
                  styles.mapOverviewText,
                  { color: colors.text },
                ]}
              >
                {routeLoading
                  ? "Updating route"
                  : roadRoute
                    ? `${formatDistance(
                        roadRoute.distanceKm,
                      )} · ${formatDuration(
                        roadRoute.durationSeconds,
                      )}`
                    : routeUnavailable
                      ? "Route preview unavailable"
                      : "Route selected"}
              </Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Recenter map"
            onPress={() => void recenterMap()}
            style={[
              styles.recenterButton,
              {
                bottom: mapPickerSlot
                ? themeSpacing.md
                : panelHeight + themeSpacing.sm,
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.border,
              },
            ]}
          >
            {mapLoading ? (
              <ActivityIndicator
                size="small"
                color={colors.blue}
              />
            ) : (
              <Ionicons
                name="locate-outline"
                size={20}
                color={colors.blue}
              />
            )}
          </Pressable>

          {/* Explicit confirmation for map-pin selections. */}
         {mapPickerSlot ? (
            <View
              style={[
                styles.mapPickerPanel,
                {
                  bottom: themeSpacing.md,
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.mapPickerAddressRow}>
                <Ionicons
                  name="location-outline"
                  size={17}
                  color={colors.blue}
                />

                <View style={styles.mapPickerAddressCopy}>
                  <Text
                    style={common.eyebrow}
                  >
                    MOVING{" "}
                    {mapPickerSlot === "pickup"
                      ? "PICKUP"
                      : mapPickerSlot === "delivery"
                        ? "DROP-OFF"
                        : `STOP ${(stopIndexForSlot(mapPickerSlot) ?? 0) + 1}`}{" "}
                    PIN
                  </Text>

                  <Text
                    numberOfLines={1}
                    style={[
                      styles.mapPickerAddress,
                      { color: colors.text },
                    ]}
                  >
                    {mapReverseLoading
                      ? "Finding address…"
                      : mapAddress ||
                        "Drag the map to position the pin"}
                  </Text>
                </View>
              </View>
                 <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel map selection"
                    onPress={cancelMapPicker}
                    style={styles.cancelMapButton}
                  >
                    <Text
                      style={[
                        styles.cancelMapButtonText,
                        { color: colors.textMuted },
                      ]}
                    >
                      Cancel
                    </Text>
                  </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={
                  mapReverseLoading ||
                  !isValidPoint(
                    pointFromRegion(mapRegion),
                  )
                }
                onPress={() => void confirmMapPoint()}
                style={[
                  styles.confirmMapButton,
                  {
                    backgroundColor: colors.navy,
                    opacity: mapReverseLoading ? 0.7 : 1,
                  },
                ]}
              >
                <Text
  style={[
    common.primaryButtonText,
  ]}
>
                  Confirm{" "}
                  {mapPickerSlot === "pickup"
                    ? "pickup"
                    : mapPickerSlot === "delivery"
                      ? "drop-off"
                      : `stop ${(stopIndexForSlot(mapPickerSlot) ?? 0) + 1}`}
                </Text>

                <Ionicons
                  name="checkmark"
                  size={18}
                  color={common.primaryButtonText.color}
                />
              </Pressable>
            </View>
          ) : null}

          {/* The same rounded panel changes from recents to transport. */}
        {!mapPickerSlot ? (
        <View
            style={[
            styles.bottomPanel,
              {
                height: panelHeight,
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.border,
              },
            ]}
          >
            {canShowRoute ? (
              <>
                <View style={styles.panelHeader}>
                  <View style={styles.panelHeaderCopy}>
                    <Text
                      style={[
                        common.title,
                        styles.panelTitle,
                      ]}
                    >
                      {isLiveTrackingEdit ? "Your transport" : "Choose transport"}
                    </Text>

                    <Text style={common.subtitle}>
                      {isLiveTrackingEdit
                        ? "Your accepted transport stays the same. The price updates with this route."
                        : "Live prices for this route"}
                    </Text>
                  </View>

                  {quotesLoading ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.blue}
                    />
                  ) : null}
                </View>

                <ScrollView
                  style={styles.panelBody}
                  contentContainerStyle={styles.panelBodyContent}
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.transportList}>
                    {TRANSPORT_OPTIONS
                      .filter((option) =>
                        !isLiveTrackingEdit || option.type === selectedTransport
                      )
                      .map(renderTransportOption)}
                  </View>

                  {quotesUnavailable ? (
                    <View style={styles.quoteStatusRow}>
                      <Text
                        style={[
                          styles.quoteStatusText,
                          { color: colors.textMuted },
                        ]}
                      >
                        Prices are temporarily unavailable.
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          if (!pickup || !delivery) return;

                          const params = {
                            category: "pickup_delivery",
                            pickupLat: String(pickup.point.lat),
                            pickupLng: String(pickup.point.lng),
                            destinationLat: String(delivery.point.lat),
                            destinationLng: String(delivery.point.lng),
                            stops: routeStopsJson,
                            itemSize: isLiveTrackingEdit ? routeEditParams.itemSize || "none" : "none",
                            itemBudgetAmount: isLiveTrackingEdit ? routeEditParams.itemBudgetAmount || "0" : "0",
                            priority: isLiveTrackingEdit ? routeEditParams.priority || "standard" : "standard",
                          };

                          setQuotesLoading(true);
                          setQuotesUnavailable(false);

                          dispatchGet<TransportQuotesResponse>(
                            "transportQuotes",
                            params,
                          )
                            .then((result) => {
                              const nextQuotes =
                                result.quotes || [];

                              setQuotes(nextQuotes);
                              setRoadRoute(result.route ? {
                                distanceKm: Number(result.route.distanceKm),
                                distanceMeters: Number(result.route.distanceMeters),
                                durationSeconds: Number(result.route.durationSeconds),
                                coordinates: Array.isArray(result.route.coordinates)
                                  ? result.route.coordinates
                                  : [],
                              } : null);

                              setSelectedTransport((current) =>
                                current &&
                                nextQuotes.some(
                                  (quote) =>
                                    quote.transportType ===
                                      current &&
                                    quote.available &&
                                    quote.amount !== null,
                                )
                                  ? current
                                  : null,
                              );
                            })
                            .catch(() => {
                              setQuotesUnavailable(true);
                            })
                            .finally(() => {
                              setQuotesLoading(false);
                            });
                        }}
                        style={styles.retryButton}
                      >
                        <Text
                          style={[
                            styles.retryButtonText,
                            { color: colors.blue },
                          ]}
                        >
                          Retry
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}


                  
                  {!isLiveTrackingEdit ? (
                    <View style={styles.paymentSection}>
  <View style={styles.paymentControlsRow}>
    {/* Personal / Business selector */}
    <View
      style={[
        styles.accountModeToggle,
        { backgroundColor: colors.surface },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Personal account"
        accessibilityState={{
          selected: accountMode === "personal",
        }}
        onPress={() => setAccountMode("personal")}
        style={[
          styles.accountModeButton,
          {
            backgroundColor:
              accountMode === "personal"
                ? colors.surfaceElevated
                : "transparent",
          },
        ]}
      >
        <Ionicons
          name="person"
          size={19}
          color={
            accountMode === "personal"
              ? colors.text
              : colors.textMuted
          }
        />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Business account"
        accessibilityState={{
          selected: accountMode === "business",
        }}
        onPress={() => setAccountMode("business")}
        style={[
          styles.accountModeButton,
          {
            backgroundColor:
              accountMode === "business"
                ? colors.surfaceElevated
                : "transparent",
          },
        ]}
      >
        <Ionicons
          name="briefcase"
          size={19}
          color={
            accountMode === "business"
              ? colors.text
              : colors.textMuted
          }
        />
      </Pressable>
    </View>

    <View
      style={[
        styles.paymentDivider,
        { backgroundColor: colors.border },
      ]}
    />

{/* Payment selector opens the shared SaMi overlay. */}
<Pressable
  accessibilityRole="button"
  accessibilityLabel="Choose payment method"
  onPress={openPaymentMethodOverlay}
  style={[
    styles.paymentSelector,
    {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      gap: spacing.sm,
    },
  ]}
>
  <Ionicons
    name={
      paymentMethod === "cash"
        ? "cash-outline"
        : "phone-portrait-outline"
    }
    size={21}
    color={colors.text}
  />

  <Text
    style={[
      styles.paymentSelectorText,
      { color: colors.text },
    ]}
  >
    {paymentMethod === "cash" ? "Cash" : "M-PESA"}
  </Text>

  <Ionicons
    name="chevron-down"
    size={19}
    color={colors.textMuted}
  />
</Pressable>
  </View>

</View>
 ) : null}
                </ScrollView>

                <Pressable
                  accessibilityRole="button"
                  disabled={!continueEnabled}
                  onPress={() => void continueWithRoute()}
                  style={[
                    styles.continueButton,
                    {
                      backgroundColor: colors.navy,
                      opacity: continueEnabled ? 1 : 0.42,
                    },
                  ]}
                >
                  {continuing ? (
                    <ActivityIndicator color={common.primaryButtonText.color} />
                  ) : (
                    <>
                        <Text
                          style={[
                            common.primaryButtonText,
                          ]}
                        >
                             {isLiveTrackingEdit
                            ? "Confirm changes"
                            : "Continue"}
                        </Text>

                      <Ionicons
                       name={isLiveTrackingEdit ? "checkmark" : "arrow-forward"}
                        size={18}
                        color={common.primaryButtonText.color}
                      />
                    </>
                  )}
                </Pressable>
              </>
            ) : (
              <>
                <View style={styles.panelHeader}>
                  <View style={styles.panelHeaderCopy}>
                    <Text
                      style={[
                        common.title,
                        styles.panelTitle,
                      ]}
                    >
                      Recent places
                    </Text>

                    <Text
                      style={common.subtitle}
                    >
                      Choose a saved place or set one on the map
                    </Text>
                  </View>

                  <Ionicons
                    name="time-outline"
                    size={20}
                    color={colors.textMuted}
                  />
                </View>

                {recentPlaces.length ? (
                  <ScrollView
                    style={styles.recentList}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                  >
                    {recentPlaces
                      .slice(0, 4)
                      .map(renderRecentPlace)}
                  </ScrollView>
                ) : (
                  <View
                    style={[
                      styles.emptyRecent,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Ionicons
                      name="map-outline"
                      size={21}
                      color={colors.textMuted}
                    />

                    <Text
                      style={[
                        styles.emptyRecentText,
                        { color: colors.textMuted },
                      ]}
                    >
                      Your recent places will appear here. You can also type in either row or move the map.
                    </Text>
                  </View>
                )}


              </>
            )}
                   </View>
        ) : null}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeRoot: { flex: 1 },
  screen: {
    flex: 1,
    position: "relative",
    overflow: "hidden",
  },

topControls: {
  position: "absolute",
  top: themeSpacing.sm,
  left: themeSpacing.md,
  right: themeSpacing.md,
  maxHeight: "64%",
  zIndex: 20,
  gap: 0,
},

   topRow: {
    height: 47,
    flexDirection: "row",
    alignItems: "center",
   gap: themeSpacing.sm,
  },

pickupTopRow: {
  flex: 1,
  minWidth: 0,
  marginRight: 0,
},

dropoffRow: {
  marginLeft: 48,
 paddingRight: themeSpacing.xxxl,
  marginTop: 0,
},

swapButton: {
  position: "absolute",
  right: 0,
  top: 31,
  width: 32,
  height: 32,
  borderRadius: 10,
  borderWidth: 1,
  alignItems: "center",
  justifyContent: "center",
  zIndex: 25,
  elevation: 5,
},
  
  topBar: {
    height: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  modePill: {
    height: 34,
    paddingHorizontal: themeSpacing.md,
    borderRadius: 17,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },

  modeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },

  modePillText: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.9,
  },

  routeCard: {
    borderRadius: 17,
    borderWidth: 1,
    padding: 6,
    gap: 0,
    elevation: 5,
    shadowColor: "#000000",
    shadowOpacity: 0.11,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },

  locationRow: {
    height: 47,
    borderRadius: 12,
    borderWidth: 1.3,
    paddingHorizontal: themeSpacing.sm,
    flexDirection: "row",
    alignItems: "center",
   gap: themeSpacing.sm,
  },

  locationIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },

  locationText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },


  locationInput: {
    minHeight: 19,
    paddingHorizontal: 0,
    paddingVertical: 0,
    margin: 0,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },

  locationSubtitle: {
    display: "none",
    fontSize: 10,
    lineHeight: 13,
  },

  clearButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },

  mapButton: {
    width: 29,
    height: 29,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },

  mapPickerIcon: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },

  mapPickerPinOverlay: {
    position: "absolute",
    top: -5,
    right: -5,
  },

  routeRowDivider: {
    height: 5,
    width: 1,
    marginLeft: 23,
  },

  suggestionCard: {
    position: "absolute",
    top: 118,
    left: themeSpacing.md,
    right: themeSpacing.md,
    zIndex: 30,
    borderWidth: 1,
    borderRadius: 16,
    overflow: "hidden",
    maxHeight: 250,
    elevation: 9,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },


  suggestionHeader: {
    minHeight: 48,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  suggestionHeaderCopy: {
    flex: 1,
    gap: 2,
  },

  suggestionEyebrow: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.8,
  },

  suggestionHint: {
    fontSize: 10,
    lineHeight: 14,
  },

  suggestionList: {
    maxHeight: 195,
  },

  suggestionRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
   paddingHorizontal: themeSpacing.md,
    paddingVertical: themeSpacing.sm,
    gap: themeSpacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

suggestionIcon: {
  width: 42,
  height: 42,
  borderRadius: 12,
  alignItems: "center",
  justifyContent: "center",
},

  suggestionText: {
    flex: 1,
    minWidth: 0,
    gap: themeSpacing.xs,
  },

  suggestionTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },

  suggestionSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },

  noSuggestions: {
    minHeight: 52,
    paddingHorizontal: 13,
    justifyContent: "center",
  },

  noSuggestionsText: {
    fontSize: 11,
    lineHeight: 15,
  },

  fixedPin: {
    position: "absolute",
    left: "50%",
    top: "50%",
    marginLeft: -22,
    marginTop: -43,
    alignItems: "center",
    zIndex: 5,
  },

  pinShadow: {
    width: 8,
    height: 4,
    borderRadius: 5,
    opacity: 0.28,
    marginTop: -2,
  },

  mapOverviewChip: {
    position: "absolute",
   left: themeSpacing.md,
    minHeight: 34,
    paddingHorizontal: themeSpacing.sm,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: themeSpacing.sm,
    zIndex: 8,
    elevation: 4,
  },

  mapOverviewText: {
    fontSize: 12,
    fontWeight: "800",
  },

  recenterButton: {
    position: "absolute",
    right: themeSpacing.md,
    width: 40,
    height: 40,
    borderWidth: 1,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 8,
    elevation: 4,
  },

  mapPickerPanel: {
    position: "absolute",
    left: themeSpacing.md,
    right: themeSpacing.sm,
    padding: themeSpacing.sm,
    borderWidth: 1,
    borderRadius: 15,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    zIndex: 12,
    elevation: 5,
  },

  mapPickerAddressRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: themeSpacing.sm,
  },

  mapPickerAddressCopy: {
    flex: 1,
    minWidth: 0,
    gap: themeSpacing.xs,
  },


  mapPickerAddress: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "700",
  },

  cancelMapButton: {
  minHeight: 38,
  paddingHorizontal: themeSpacing.xs,
  borderRadius: 11,
  alignItems: "center",
  justifyContent: "center",
},

cancelMapButtonText: {
  fontSize: 13,
  fontWeight: "800",
},

  confirmMapButton: {
    minHeight: 38,
    paddingHorizontal: themeSpacing.sm,
    borderRadius: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: themeSpacing.xs,
  },


  bottomPanel: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 25,
    borderTopRightRadius: 25,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: themeSpacing.md,
    paddingTop: themeSpacing.sm,
    paddingBottom: themeSpacing.sm,
    gap: themeSpacing.sm,
    zIndex: 15,
    elevation: 12,
    shadowColor: "#000000",
    shadowOpacity: 0.15,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: -4 },
  },

  panelHeader: {
    minHeight: 35,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: themeSpacing.sm,
  },

  panelHeaderCopy: {
    flex: 1,
    gap: themeSpacing.xs,
  },

  panelTitle: {
    fontSize: 18,
    lineHeight: 23,
    fontWeight: "900",
  },


  recentList: {
    flex: 1,
  },

  recentRow: {
    minHeight: 43,
    paddingHorizontal: 3,
    paddingVertical: 5,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  recentIcon: {
    width: 29,
    height: 29,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },

  recentText: {
    flex: 1,
  },

  emptyRecent: {
    flex: 1,
    minHeight: 78,
    borderWidth: 1,
    borderRadius: 14,
    padding: themeSpacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: themeSpacing.sm,
  },

  emptyRecentText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
  },

  panelBody: {
    flex: 1,
    minHeight: 0,
  },

  panelBodyContent: {
    gap: themeSpacing.sm,
    paddingBottom: themeSpacing.xs,
  },

  transportList: {
    gap: themeSpacing.xs,
  },

transportCard: {
  minHeight: 82,
  borderRadius: 15,
  borderWidth: 1.4,
  paddingHorizontal: 11,
  paddingVertical: 8,
  flexDirection: "row",
  alignItems: "center",
  gap: themeSpacing.md,
},

transportImage: {
  width: 96,
  height: 62,
},

transportCopy: {
  flex: 1,
  minWidth: 0,
  justifyContent: "center",
  gap: themeSpacing.xs,
},

transportPrice: {
  fontSize: 18,
  fontWeight: "900",
},

transportSubline: {
  fontSize: 13,
  lineHeight: 18,
  fontWeight: "600",
},

transportSelection: {
  width: 27,
  alignItems: "center",
  justifyContent: "center",
},

  transportPriceBlock: {
    alignItems: "flex-end",
    justifyContent: "center",
    gap: themeSpacing.xs,
  },

  paymentSection: {
 marginTop: themeSpacing.sm,
  gap: themeSpacing.sm,
},

paymentControlsRow: {
  minHeight: 50,
  flexDirection: "row",
  alignItems: "center",
  gap: themeSpacing.sm,
},

accountModeToggle: {
  flexDirection: "row",
  alignItems: "center",
  padding: themeSpacing.xs,
  borderRadius: 25,
},

accountModeButton: {
  width: 42,
  height: 42,
  borderRadius: 22,
  alignItems: "center",
  justifyContent: "center",
},

paymentDivider: {
  width: 1,
  height: 36,
},

paymentSelector: {
  flex: 1,
  minWidth: 0,
  minHeight: 48,
  borderWidth: 1,
  borderRadius: 25,
  paddingHorizontal: themeSpacing.md,
  flexDirection: "row",
  alignItems: "center",
  gap: themeSpacing.sm,
},

paymentSelectorText: {
  flex: 1,
  fontSize: 15,
  fontWeight: "800",
},


  unavailableText: {
    fontSize: 9,
    fontWeight: "700",
  },

  quoteStatusRow: {
    minHeight: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  quoteStatusText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },

  retryButton: {
   paddingHorizontal: themeSpacing.sm,
    paddingVertical: themeSpacing.xs,
  },

  retryButtonText: {
    fontSize: 13,
    fontWeight: "900",
  },


  continueButton: {
    minHeight: 40,
    borderRadius: 13,
   paddingHorizontal: themeSpacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
   gap: themeSpacing.sm,
  },

});