import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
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

const NAIROBI_REGION: Region = {
  latitude: -1.286389,
  longitude: 36.817223,
  latitudeDelta: 0.025,
  longitudeDelta: 0.025,
};

const LIGHT_MAP_STYLE: any[] = [
  {
    elementType: "geometry",
    stylers: [{ color: "#F1F5FA" }],
  },
  {
    elementType: "labels.text.fill",
    stylers: [{ color: "#53657B" }],
  },
  {
    elementType: "labels.text.stroke",
    stylers: [{ color: "#F1F5FA" }],
  },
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
  {
    elementType: "geometry",
    stylers: [{ color: "#18283B" }],
  },
  {
    elementType: "labels.text.fill",
    stylers: [{ color: "#A9B8CC" }],
  },
  {
    elementType: "labels.text.stroke",
    stylers: [{ color: "#18283B" }],
  },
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
  {
    featureType: "transit",
    stylers: [{ visibility: "off" }],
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
): boolean {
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

function exactlySamePoint(a: GeoPoint, b: GeoPoint) {
  return (
    Math.abs(a.lat - b.lat) < 0.000001 &&
    Math.abs(a.lng - b.lng) < 0.000001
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
  };
}

export default function RouteSelectionScreen({
  mode,
}: {
  mode: RouteMode;
}) {
  const {
    colors,
    common,
    isDark,
    showOverlay,
  } = useSaMiTheme();

  const [pickup, setPickup] = useState<RoutePlace | null>(null);
  const [delivery, setDelivery] = useState<RoutePlace | null>(null);

  const [editing, setEditing] = useState<LocationSlot>(
    mode === "send" ? "delivery" : "pickup",
  );

  const [focusedSlot, setFocusedSlot] =
    useState<LocationSlot | null>(null);

  const [devicePoint, setDevicePoint] =
    useState<GeoPoint | null>(null);

  const [history, setHistory] = useState<ErrandHistoryItem[]>([]);

  const [searchText, setSearchText] = useState("");
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [suggestions, setSuggestions] =
    useState<PlaceSuggestion[]>([]);

  const [locationLoading, setLocationLoading] = useState(true);
  const [searchLoading, setSearchLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState("");

  const [locationError, setLocationError] = useState("");

  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const [mapLoading, setMapLoading] = useState(false);
  const [reverseLoading, setReverseLoading] = useState(false);

  const [mapRegion, setMapRegion] =
    useState<Region>(NAIROBI_REGION);

  const [mapSelectedPlace, setMapSelectedPlace] =
    useState<RoutePlace | null>(null);

  const [mapAddressText, setMapAddressText] = useState("");
  const [mapAddressFocused, setMapAddressFocused] =
    useState(false);

 const scrollRef = useRef<ScrollViewInstance>(null);
  const mapRef = useRef<MapView | null>(null);
const mapBottomSheetRef = useRef<ScrollViewInstance>(null);

  const pickupRowY = useRef(0);
  const deliveryRowY = useRef(0);

  const searchSequence = useRef(0);
  const mapReverseSequence = useRef(0);

  const searchBiasPoint = useRef<GeoPoint | null>(null);
  const lastMapReversePoint = useRef<GeoPoint | null>(null);

  const mapAddressEdited = useRef(false);

  const sessionTokens = useRef({
    pickup: createPlacesSessionToken(),
    delivery: createPlacesSessionToken(),
  });

  const routeComplete = Boolean(pickup && delivery);

  const editingLabel =
    editing === "pickup" ? "Pickup" : "Drop-off";

  const activePlace =
    editing === "pickup" ? pickup : delivery;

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

      places.push({
        label,
        subtitle: "",
        fullAddress: label,
        point,
      });
    }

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
     KEYBOARD AWARENESS
  ------------------------------------------------------- */

  useEffect(() => {
    const keyboardSubscription = Keyboard.addListener(
      "keyboardDidShow",
      () => {
        const activeY =
          focusedSlot === "pickup"
            ? pickupRowY.current
            : focusedSlot === "delivery"
              ? deliveryRowY.current
              : null;

        if (activeY !== null) {
          scrollRef.current?.scrollTo({
            y: Math.max(0, activeY - 22),
            animated: true,
          });
        }
      },
    );

    const hideSubscription = Keyboard.addListener(
      "keyboardDidHide",
      () => {
        if (!mapPickerOpen) {
          setFocusedSlot(null);
        }
      },
    );

    return () => {
      keyboardSubscription.remove();
      hideSubscription.remove();
    };
  }, [focusedSlot, mapPickerOpen]);

  /* -------------------------------------------------------
     CURRENT DEVICE LOCATION
  ------------------------------------------------------- */

  useEffect(() => {
    let active = true;

    async function loadCurrentLocation() {
      setLocationLoading(true);

      try {
        const permission =
          await Location.requestForegroundPermissionsAsync();

        if (!permission.granted) {
          throw new Error(
            "Allow location access to use your current location.",
          );
        }

        const position =
          await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });

        if (!active) return;

        const point: GeoPoint = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };

        const currentPlace: RoutePlace = {
          label: "Current location",
          subtitle: "Finding address...",
          fullAddress: "Current location",
          point,
        };

        setDevicePoint(point);
        searchBiasPoint.current = point;

        if (mode === "send") {
          setPickup((current) => current ?? currentPlace);
        } else {
          setDelivery((current) => current ?? currentPlace);
        }

        try {
          const result = await locationGet<{
            point: GeoPoint;
            label: string;
          }>({
            action: "reverse",
            lat: String(point.lat),
            lng: String(point.lng),
          });

          if (!active) return;

          const resolvedPlace = routePlaceFromAddress(
            result.label || "",
            point,
            "Current location",
          );

          const replaceGpsPrefill = (
            current: RoutePlace | null,
          ) => {
            if (!current) return resolvedPlace;

            if (
              current.fullAddress === "Current location" &&
              samePoint(current.point, point)
            ) {
              return resolvedPlace;
            }

            return current;
          };

          if (mode === "send") {
            setPickup(replaceGpsPrefill);
          } else {
            setDelivery(replaceGpsPrefill);
          }
        } catch {
          // The coordinates remain valid even if reverse
          // geocoding cannot provide a readable address.
        }
      } catch (error) {
        if (active) {
          setLocationError(
            error instanceof Error
              ? error.message
              : "Could not get your current location.",
          );
        }
      } finally {
        if (active) {
          setLocationLoading(false);
        }
      }
    }

    void loadCurrentLocation();

    return () => {
      active = false;
    };
  }, [mode]);

  /* -------------------------------------------------------
     CUSTOMER ERRAND HISTORY
  ------------------------------------------------------- */

  useEffect(() => {
    let active = true;

    dispatchGet<{
      errands: ErrandHistoryItem[];
    }>("errands")
      .then((result) => {
        if (active) {
          setHistory(result.errands || []);
        }
      })
      .catch(() => {
        if (active) setHistory([]);
      });

    return () => {
      active = false;
    };
  }, []);

  /* -------------------------------------------------------
     INPUT FOCUS AND SEARCH
  ------------------------------------------------------- */

  function focusLocationInput(slot: LocationSlot) {
    const isChangingSlot = editing !== slot;

    if (isChangingSlot || focusedSlot !== slot) {
      const selectedPlace =
        slot === "pickup" ? pickup : delivery;

      setEditing(slot);
      setFocusedSlot(slot);

      setSearchText(selectedPlace?.label || "");
      setSearchEnabled(false);
      setSuggestions([]);
      setResolvingId("");
      setLocationError("");

      sessionTokens.current[slot] =
        createPlacesSessionToken();

      searchBiasPoint.current = devicePoint;
    }

    const rowY =
      slot === "pickup"
        ? pickupRowY.current
        : deliveryRowY.current;

    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({
        y: Math.max(0, rowY - 22),
        animated: true,
      });
    });
  }

  function handleMainSearchChange(value: string) {
    searchBiasPoint.current = devicePoint;

    setSearchText(value);
    setSearchEnabled(true);
    setLocationError("");
  }

  function handleMapAddressChange(value: string) {
    mapAddressEdited.current = true;

    setMapAddressText(value);
    setSearchText(value);
    setSearchEnabled(true);
    setMapSelectedPlace(null);
    setLocationError("");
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

    searchBiasPoint.current = mapPickerOpen
      ? pointFromRegion(mapRegion)
      : devicePoint;

    const timeout = setTimeout(async () => {
      setSearchLoading(true);

      try {
        const token = sessionTokens.current[editing];
        const biasPoint = searchBiasPoint.current;

        const result = await locationGet<{
          suggestions: PlaceSuggestion[];
        }>({
          action: "suggest",
          q: query,
          sessionToken: token,
          ...(biasPoint
            ? {
                lat: String(biasPoint.lat),
                lng: String(biasPoint.lng),
              }
            : {}),
        });

        if (
          active &&
          sequence === searchSequence.current
        ) {
          setSuggestions(result.suggestions || []);
        }
      } catch (error) {
        if (
          active &&
          sequence === searchSequence.current
        ) {
          setSuggestions([]);

          setLocationError(
            error instanceof Error
              ? error.message
              : "Location search failed.",
          );
        }
      } finally {
        if (
          active &&
          sequence === searchSequence.current
        ) {
          setSearchLoading(false);
        }
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [
    searchText,
    searchEnabled,
    editing,
    mapPickerOpen,
    mapRegion,
    devicePoint,
  ]);

  /* -------------------------------------------------------
     COMMIT A LOCATION
  ------------------------------------------------------- */

  function commitLocation(
    slot: LocationSlot,
    place: RoutePlace,
  ) {
    if (!isValidPoint(place.point)) {
      setLocationError("This location does not have valid coordinates.");
      return;
    }

    if (slot === "pickup") {
      setPickup(place);
      setEditing("delivery");
    } else {
      setDelivery(place);
      setEditing("pickup");
    }

    sessionTokens.current[slot] =
      createPlacesSessionToken();

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setResolvingId("");
    setFocusedSlot(null);

    Keyboard.dismiss();
  }

  /* -------------------------------------------------------
     RESOLVE A GOOGLE PLACE
  ------------------------------------------------------- */

  async function resolveSuggestion(
    suggestion: PlaceSuggestion,
  ) {
    if (!suggestion.placeId && !suggestion.id) return;
    if (resolvingId) return;

    const targetSlot = editing;
    const isMapSelection = mapPickerOpen;
    const token = sessionTokens.current[targetSlot];

    Keyboard.dismiss();

    setResolvingId(suggestion.id);
    setLocationError("");

    try {
      const result = await locationGet<{
        point: GeoPoint;
        label: string;
      }>({
        action: "resolve",
        placeId: suggestion.placeId || suggestion.id,
        sessionToken: token,
      });

      if (!isValidPoint(result.point)) {
        throw new Error(
          "Google returned an invalid location.",
        );
      }

      const place: RoutePlace = {
        label:
          suggestion.label ||
          routePlaceFromAddress(
            result.label || suggestion.fullAddress,
            result.point,
            "Selected location",
          ).label,
        subtitle: suggestion.subtitle || "",
        fullAddress:
          result.label ||
          suggestion.fullAddress ||
          suggestion.label,
        point: result.point,
        placeId: suggestion.placeId || suggestion.id,
      };

      if (isMapSelection) {
        const region = toRegion(result.point);

        setMapSelectedPlace(place);
        setMapRegion(region);

        setMapAddressText(place.fullAddress);
        mapAddressEdited.current = false;
        lastMapReversePoint.current = result.point;

        mapReverseSequence.current += 1;
        setReverseLoading(false);

        setSearchText("");
        setSearchEnabled(false);
        setSuggestions([]);

        sessionTokens.current[targetSlot] =
          createPlacesSessionToken();

        mapRef.current?.animateToRegion(region, 350);
      } else {
        commitLocation(targetSlot, place);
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

  async function refreshMapAddress(
    point: GeoPoint,
    slot: LocationSlot,
  ) {
    const sequence = ++mapReverseSequence.current;

    setReverseLoading(true);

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
      if (mapAddressEdited.current) return;

      const fallback =
        slot === "pickup"
          ? "Pickup location"
          : "Drop-off location";

      setMapAddressText(
        result.label?.trim() || fallback,
      );
    } catch {
      if (sequence !== mapReverseSequence.current) return;
      if (mapAddressEdited.current) return;

      setMapAddressText(
        slot === "pickup"
          ? "Pickup location"
          : "Drop-off location",
      );
    } finally {
      if (sequence === mapReverseSequence.current) {
        setReverseLoading(false);
      }
    }
  }

  /* -------------------------------------------------------
     OPEN THE FULL-SCREEN MAP PICKER
  ------------------------------------------------------- */

  function openMapPicker(slot: LocationSlot) {
    const savedPlace =
      slot === "pickup" ? pickup : delivery;

    const point =
      savedPlace?.point ||
      devicePoint || {
        lat: NAIROBI_REGION.latitude,
        lng: NAIROBI_REGION.longitude,
      };

    const region = toRegion(point);

    setEditing(slot);
    setFocusedSlot(null);

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setResolvingId("");
    setLocationError("");

    setMapSelectedPlace(null);
    setMapRegion(region);

    setMapAddressText(
      savedPlace?.fullAddress ||
        savedPlace?.label ||
        "",
    );

    mapAddressEdited.current = false;
    lastMapReversePoint.current = point;

    sessionTokens.current[slot] =
      createPlacesSessionToken();

    setMapPickerOpen(true);

    Keyboard.dismiss();

    void refreshMapAddress(point, slot);
  }

  function closeMapPicker() {
    mapReverseSequence.current += 1;

    setMapPickerOpen(false);
    setMapSelectedPlace(null);

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);

    setMapAddressFocused(false);
    setReverseLoading(false);
    setLocationError("");

    mapAddressEdited.current = false;

    sessionTokens.current[editing] =
      createPlacesSessionToken();

    Keyboard.dismiss();
  }

  /* -------------------------------------------------------
     MAP MOVEMENT
  ------------------------------------------------------- */

  function handleMapRegionChange(region: Region) {
    const point = pointFromRegion(region);

    setMapRegion(region);

    if (
      lastMapReversePoint.current &&
      exactlySamePoint(lastMapReversePoint.current, point)
    ) {
      return;
    }

    lastMapReversePoint.current = point;

    setMapSelectedPlace(null);

    mapAddressEdited.current = false;

    setMapAddressFocused(false);

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);

    void refreshMapAddress(point, editing);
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

    const fallback =
      editing === "pickup"
        ? "Pickup location"
        : "Drop-off location";

    let address = mapAddressText.trim();

    if (!address && mapSelectedPlace) {
      address = mapSelectedPlace.fullAddress;
    }

    if (!address) {
      setReverseLoading(true);

      try {
        const result = await locationGet<{
          point: GeoPoint;
          label: string;
        }>({
          action: "reverse",
          lat: String(point.lat),
          lng: String(point.lng),
        });

        address = result.label?.trim() || fallback;
      } catch {
        address = fallback;
      } finally {
        setReverseLoading(false);
      }
    }

    const place = routePlaceFromAddress(
      address,
      point,
      fallback,
    );

    if (
      mapSelectedPlace &&
      samePoint(mapSelectedPlace.point, point)
    ) {
      place.placeId = mapSelectedPlace.placeId;
    }

    mapReverseSequence.current += 1;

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
      const permission =
        await Location.requestForegroundPermissionsAsync();

      if (!permission.granted) {
        throw new Error(
          "Allow location access to find your position.",
        );
      }

      const position =
        await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });

      const point: GeoPoint = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };

      setDevicePoint(point);
      setMapSelectedPlace(null);

      mapAddressEdited.current = false;

      const region = toRegion(point);

      setMapRegion(region);
      lastMapReversePoint.current = point;

      mapRef.current?.animateToRegion(region, 350);

      void refreshMapAddress(point, editing);
    } catch (error) {
      setLocationError(
        error instanceof Error
          ? error.message
          : "Could not find your current location.",
      );
    } finally {
      setMapLoading(false);
    }
  }

  /* -------------------------------------------------------
     SWAP PICKUP AND DELIVERY
  ------------------------------------------------------- */

  function swapLocations() {
    setPickup(delivery);
    setDelivery(pickup);

    setEditing("pickup");
    setFocusedSlot(null);

    setSearchText("");
    setSearchEnabled(false);
    setSuggestions([]);
    setLocationError("");

    sessionTokens.current.pickup =
      createPlacesSessionToken();

    sessionTokens.current.delivery =
      createPlacesSessionToken();

    Keyboard.dismiss();
  }

  /* -------------------------------------------------------
     SELECT A RECENT PLACE
  ------------------------------------------------------- */

  function selectRecentPlace(place: RoutePlace) {
    const targetSlot = focusedSlot || editing;

    commitLocation(targetSlot, place);
  }

  /* -------------------------------------------------------
     RENDER LOCATION INPUT
  ------------------------------------------------------- */

  function renderLocationField(
    slot: LocationSlot,
    place: RoutePlace | null,
  ) {
    const isPickup = slot === "pickup";
    const isFocused = focusedSlot === slot;
    const isEditingThisField = editing === slot;

    const inputValue =
      (isFocused || (isEditingThisField && searchEnabled))
        ? searchText
        : place?.label || "";

    const isSearchingThisField =
      isEditingThisField &&
      searchEnabled &&
      searchText.trim().length >= 3;

    return (
      <View
        onLayout={(event) => {
          const y = event.nativeEvent.layout.y;

          if (slot === "pickup") {
            pickupRowY.current = y;
          } else {
            deliveryRowY.current = y;
          }
        }}
        style={[
          styles.locationRow,
          {
            backgroundColor: colors.surfaceElevated,
            borderColor: isFocused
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
                : "location"
            }
            size={19}
            color={
              isPickup
                ? colors.blue
                : colors.amber
            }
          />
        </View>

        <View style={styles.locationText}>
          <Text
            style={[
              styles.locationLabel,
              { color: colors.textMuted },
            ]}
          >
            {isPickup ? "PICK UP" : "DROP OFF"}
          </Text>

          <TextInput
            value={inputValue}
            onFocus={() => focusLocationInput(slot)}
            onChangeText={handleMainSearchChange}
            placeholder={
              isPickup
                ? "Enter pickup location"
                : "Enter drop-off location"
            }
            placeholderTextColor={colors.textMuted}
            autoCorrect={false}
            autoCapitalize="words"
            returnKeyType="search"
            blurOnSubmit={false}
            style={[
              styles.locationInput,
              { color: colors.text },
            ]}
          />

          {!isFocused && place?.subtitle ? (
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

          {isSearchingThisField && searchLoading ? (
            <Text
              style={[
                styles.searchStatusText,
                { color: colors.textMuted },
              ]}
            >
              Finding places...
            </Text>
          ) : null}
        </View>

        {isFocused ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isPickup
                ? "Choose pickup on map"
                : "Choose drop-off on map"
            }
            hitSlop={10}
            onPress={() => openMapPicker(slot)}
            style={[
              styles.mapButton,
              { backgroundColor: colors.blueSoft },
            ]}
          >
            <Ionicons
              name="map-outline"
              size={20}
              color={colors.blue}
            />
          </Pressable>
        ) : null}
      </View>
    );
  }

  /* -------------------------------------------------------
     RENDER PLACE SUGGESTION
  ------------------------------------------------------- */

  function renderSuggestionRow(item: PlaceSuggestion) {
    const isResolving = resolvingId === item.id;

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
          {isResolving ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
            />
          ) : (
            <Ionicons
              name="location-outline"
              size={19}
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
            {item.label}
          </Text>

          {item.subtitle ? (
            <Text
              numberOfLines={2}
              style={[
                styles.suggestionSubtitle,
                { color: colors.textMuted },
              ]}
            >
              {item.subtitle}
            </Text>
          ) : null}
        </View>

        <Ionicons
          name="arrow-up-left-box"
          size={17}
          color={colors.textMuted}
        />
      </Pressable>
    );
  }

  /* -------------------------------------------------------
     RENDER SUGGESTIONS FOR A MAIN LOCATION FIELD
  ------------------------------------------------------- */

  function renderMainSuggestions(slot: LocationSlot) {
    const shouldShow =
      !mapPickerOpen &&
      editing === slot &&
      searchEnabled &&
      searchText.trim().length >= 3 &&
      suggestions.length > 0;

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
        {suggestions.map((item) =>
          renderSuggestionRow(item),
        )}
      </View>
    );
  }

  /* -------------------------------------------------------
     RENDER RECENT PLACE
  ------------------------------------------------------- */

  function renderRecentPlace(place: RoutePlace, index: number) {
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
            size={18}
            color={colors.textMuted}
          />
        </View>

        <View style={styles.suggestionText}>
          <Text
            numberOfLines={2}
            style={[
              styles.suggestionTitle,
              { color: colors.text },
            ]}
          >
            {place.label}
          </Text>

          {place.subtitle ? (
            <Text
              numberOfLines={1}
              style={[
                styles.suggestionSubtitle,
                { color: colors.textMuted },
              ]}
            >
              {place.subtitle}
            </Text>
          ) : null}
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

  /* -------------------------------------------------------
     SCREEN
  ------------------------------------------------------- */

  return (
    <>
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
      />

      <SafeAreaView
        style={[
          common.screen,
          { flex: 1 },
        ]}
      >
        <KeyboardAvoidingView
          style={styles.keyboardContainer}
          behavior={
            Platform.OS === "ios"
              ? "padding"
              : "height"
          }
          keyboardVerticalOffset={0}
        >
          <ScrollView
            ref={scrollRef}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={
              Platform.OS === "ios"
                ? "interactive"
                : "on-drag"
            }
            contentContainerStyle={[
              common.content,
              styles.mainContent,
            ]}
          >
            {/* HEADER */}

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
                <Ionicons
                  name="arrow-back"
                  size={20}
                  color={colors.text}
                />
              </Pressable>

              <View style={styles.headerText}>
                <Text
                  style={[
                    styles.headerEyebrow,
                    { color: colors.textMuted },
                  ]}
                >
                  PICK UP & DELIVER
                </Text>

                <Text
                  style={[
                    styles.headerTitle,
                    { color: colors.text },
                  ]}
                >
                  Choose route
                </Text>
              </View>
            </View>

            {/* PICKUP AND DROP-OFF */}

            <View style={styles.routeCard}>
              {renderLocationField("pickup", pickup)}

              {renderMainSuggestions("pickup")}

              <View style={styles.connector}>
                <View
                  style={[
                    styles.connectorLine,
                    { backgroundColor: colors.border },
                  ]}
                />

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Swap pickup and delivery"
                  onPress={swapLocations}
                  style={[
                    styles.swapButton,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name="swap-vertical"
                    size={19}
                    color={colors.blue}
                  />
                </Pressable>
              </View>

              {renderLocationField("delivery", delivery)}

              {renderMainSuggestions("delivery")}
            </View>

            {/* RECENT PLACES */}

            <View style={styles.recentSection}>
              <View style={styles.recentHeader}>
                <Text
                  style={[
                    styles.sectionTitle,
                    { color: colors.text },
                  ]}
                >
                  Recent places
                </Text>

                <Ionicons
                  name="time-outline"
                  size={18}
                  color={colors.textMuted}
                />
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
                    {locationLoading ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.blue}
                      />
                    ) : (
                      <Ionicons
                        name="time-outline"
                        size={19}
                        color={colors.textMuted}
                      />
                    )}

                    <Text
                      style={[
                        styles.emptyRecentText,
                        { color: colors.textMuted },
                      ]}
                    >
                      {locationLoading
                        ? "Loading your recent places"
                        : "Your recent places will appear here"}
                    </Text>
                  </View>
                )}
              </View>
            </View>

            {/* LOCATION LOADING */}

            {locationLoading ? (
              <View style={styles.loadingRow}>
                <ActivityIndicator
                  size="small"
                  color={colors.blue}
                />

                <Text
                  style={[
                    styles.loadingText,
                    { color: colors.textMuted },
                  ]}
                >
                  Locating your device
                </Text>
              </View>
            ) : null}

            {/* ROUTE COMPLETION */}

            {routeComplete ? (
              <View
                style={[
                  styles.completeCard,
                  {
                    backgroundColor: colors.successSoft,
                    borderColor: colors.success,
                  },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={21}
                  color={colors.success}
                />

                <Text
                  style={[
                    styles.completeText,
                    { color: colors.text },
                  ]}
                >
                  Both locations selected
                </Text>
              </View>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>

        {/* -------------------------------------------------
            FULL-SCREEN MAP PICKER
        ------------------------------------------------- */}

        {mapPickerOpen ? (
          <View
            style={[
              StyleSheet.absoluteFill,
              styles.mapOverlay,
              { backgroundColor: colors.paper },
            ]}
          >
            <SafeAreaView
              edges={["bottom"]}
              style={[
                styles.mapScreen,
                { backgroundColor: colors.paper },
              ]}
            >
              <KeyboardAvoidingView
                style={styles.keyboardContainer}
                behavior={
                  Platform.OS === "ios"
                    ? "padding"
                    : "height"
                }
                keyboardVerticalOffset={0}
              >
                {/* MAP HEADER */}

                <View style={styles.mapHeader}>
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
                    <Ionicons
                      name="arrow-back"
                      size={20}
                      color={colors.text}
                    />
                  </Pressable>

                  <View style={styles.mapHeaderText}>
                    <Text
                      style={[
                        styles.mapHeaderTitle,
                        { color: colors.text },
                      ]}
                    >
                      Choose {editingLabel.toLowerCase()} spot
                    </Text>

                    <Text
                      style={[
                        styles.mapHeaderSubtitle,
                        { color: colors.textMuted },
                      ]}
                    >
                      Move the map to position the pin
                    </Text>
                  </View>
                </View>

                {/* MAP */}

                <View
                  style={[
                    styles.mapArea,
                    { backgroundColor: colors.mapBackground },
                  ]}
                >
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
                    onRegionChangeComplete={
                      handleMapRegionChange
                    }
                  />

                  {/* FIXED CENTRE PIN */}

                  <View
                    pointerEvents="none"
                    style={styles.fixedPin}
                  >
                    <Ionicons
                      name="location"
                      size={43}
                      color={
                        editing === "pickup"
                          ? colors.blue
                          : colors.amber
                      }
                    />

                    <View
                      style={[
                        styles.pinShadow,
                        { backgroundColor: colors.text },
                      ]}
                    />
                  </View>

                  {/* RECENTER */}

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
                      <ActivityIndicator
                        size="small"
                        color={colors.blue}
                      />
                    ) : (
                      <Ionicons
                        name="locate"
                        size={22}
                        color={colors.blue}
                      />
                    )}
                  </Pressable>
                </View>

                {/* ADDRESS AND CONFIRMATION */}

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
                >
                  <Text
                    style={[
                      styles.mapConfirmTitle,
                      { color: colors.text },
                    ]}
                  >
                    {editing === "pickup"
                      ? "Confirm pickup spot"
                      : "Confirm drop-off spot"}
                  </Text>

                  <Text
                    style={[
                      styles.mapConfirmSubtitle,
                      { color: colors.textMuted },
                    ]}
                  >
                    Check or edit the place name before confirming.
                  </Text>

                  {/* EDITABLE MAP ADDRESS */}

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
                          mapBottomSheetRef.current?.scrollTo({
                            y: 0,
                            animated: true,
                          });
                        });
                      }}
                      onBlur={() => setMapAddressFocused(false)}
                      onChangeText={handleMapAddressChange}
                      placeholder="Place name, road or area"
                      placeholderTextColor={colors.textMuted}
                      autoCorrect={false}
                      autoCapitalize="words"
                      returnKeyType="search"
                      blurOnSubmit={false}
                      style={[
                        styles.mapAddressInput,
                        { color: colors.text },
                      ]}
                    />

                    {reverseLoading ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.blue}
                      />
                    ) : searchLoading ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.blue}
                      />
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

                  {/* MAP ADDRESS SUGGESTIONS */}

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
                      <ScrollView
                        keyboardShouldPersistTaps="handled"
                        nestedScrollEnabled
                      >
                        {suggestions.map((item) =>
                          renderSuggestionRow(item),
                        )}
                      </ScrollView>
                    </View>
                  ) : null}

                  {/* CONFIRM BUTTON */}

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
                      <ActivityIndicator
                        size="small"
                        color="#FFFFFF"
                      />
                    ) : (
                      <>
                        <Text style={styles.confirmMapButtonText}>
                          Confirm{" "}
                          {editing === "pickup"
                            ? "pickup"
                            : "drop-off"}{" "}
                          spot
                        </Text>

                        <Ionicons
                          name="checkmark"
                          size={20}
                          color="#FFFFFF"
                        />
                      </>
                    )}
                  </Pressable>
                </ScrollView>
              </KeyboardAvoidingView>
            </SafeAreaView>
          </View>
        ) : null}
      </SafeAreaView>
    </>
  );
}

/* =========================================================
   STYLES
========================================================= */

const styles = StyleSheet.create({
  keyboardContainer: {
    flex: 1,
  },

  mainContent: {
    paddingTop: 10,
    paddingBottom: 38,
    gap: 0,
  },

  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    marginBottom: 24,
  },

  backButton: {
    width: 43,
    height: 43,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  headerText: {
    flex: 1,
    gap: 3,
  },

  headerEyebrow: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1,
  },

  headerTitle: {
    fontSize: 23,
    lineHeight: 29,
    fontWeight: "900",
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

  searchStatusText: {
    fontSize: 10,
    fontWeight: "600",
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

  sectionTitle: {
    fontSize: 15,
    fontWeight: "900",
  },

  listCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },

  mainSuggestionCard: {
    marginTop: 7,
    maxHeight: 250,
  },

  suggestionRow: {
    minHeight: 66,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  suggestionIcon: {
    width: 37,
    height: 37,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  suggestionText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },

  suggestionTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
  },

  suggestionSubtitle: {
    fontSize: 11,
    lineHeight: 15,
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

  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 8,
    marginTop: 10,
  },

  loadingText: {
    fontSize: 12,
    fontWeight: "600",
  },

  completeCard: {
    minHeight: 48,
    marginTop: 18,
    paddingHorizontal: 13,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },

  completeText: {
    fontSize: 13,
    fontWeight: "800",
  },

  mapOverlay: {
    zIndex: 100,
    elevation: 100,
  },

  mapScreen: {
    flex: 1,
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

  mapHeaderText: {
    flex: 1,
    gap: 3,
  },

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
    minHeight: 110,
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
    elevation: 3,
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