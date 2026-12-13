import { router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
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

function createPlacesSessionToken() {
  return (
    Date.now().toString(36) +
    Math.random().toString(36).slice(2, 12)
  ).slice(0, 36);
}

function isValidPoint(point: GeoPoint | null | undefined) {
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

function toRegion(point: GeoPoint): Region {
  return {
    latitude: point.lat,
    longitude: point.lng,
    latitudeDelta: 0.012,
    longitudeDelta: 0.012,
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
  const { colors, common } = useSaMiTheme();

  const [pickup, setPickup] = useState<RoutePlace | null>(null);
  const [delivery, setDelivery] = useState<RoutePlace | null>(null);

  const [editing, setEditing] = useState<LocationSlot>(
    mode === "send" ? "delivery" : "pickup",
  );

  const [devicePoint, setDevicePoint] =
    useState<GeoPoint | null>(null);

  const [history, setHistory] = useState<ErrandHistoryItem[]>([]);

  const [searchText, setSearchText] = useState("");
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
  const [mapPickerKey, setMapPickerKey] = useState(0);

  const mapRef = useRef<MapView | null>(null);

  const searchSequence = useRef(0);
  const searchBiasPoint = useRef<GeoPoint | null>(null);

  const sessionTokens = useRef({
    pickup: createPlacesSessionToken(),
    delivery: createPlacesSessionToken(),
  });

  const routeComplete = Boolean(pickup && delivery);

  const activePlace = editing === "pickup" ? pickup : delivery;

  const editingLabel =
    editing === "pickup" ? "Pickup" : "Drop-off";


  function resetSearchSession(slot: LocationSlot) {
    sessionTokens.current[slot] = createPlacesSessionToken();
    setSearchText("");
    setSuggestions([]);
    setLocationError("");
  }
  function handleSearchTextChange(value: string) {
  searchBiasPoint.current = mapPickerOpen
    ? {
        lat: mapRegion.latitude,
        lng: mapRegion.longitude,
      }
    : devicePoint;

  setSearchText(value);
}
  function commitLocation(
    slot: LocationSlot,
    place: RoutePlace,
  ) {
    if (slot === "pickup") {
      setPickup(place);
      setEditing("delivery");
    } else {
      setDelivery(place);
      setEditing("pickup");
    }

    resetSearchSession(slot);
    Keyboard.dismiss();
  }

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
        subtitle: "Resolving address...",
        fullAddress: "Current location",
        point,
      };

      setDevicePoint(point);

      if (mode === "send") {
        setPickup((current) => current ?? currentPlace);
      } else {
        setDelivery((current) => current ?? currentPlace);
      }

      // Resolve the GPS coordinates into a readable address.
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
          result.label,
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
      } catch (reverseError) {
        if (active) {
          setLocationError(
            reverseError instanceof Error
              ? reverseError.message
              : "Could not resolve your current address.",
          );
        }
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
     GOOGLE PLACES AUTOCOMPLETE
  ------------------------------------------------------- */

  useEffect(() => {
    const query = searchText.trim();
    const sequence = ++searchSequence.current;
    let active = true;

    if (query.length < 3) {
      setSuggestions([]);
      setSearchLoading(false);
      return;
    }

    const timeout = setTimeout(async () => {
      setSearchLoading(true);
      setLocationError("");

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
}, [searchText, editing]);

  /* -------------------------------------------------------
     RESOLVE A GOOGLE PLACE
  ------------------------------------------------------- */

  async function resolveSuggestion(
    suggestion: PlaceSuggestion,
  ) {
    if (!suggestion.placeId && !suggestion.id) return;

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
        sessionToken: sessionTokens.current[editing],
      });

      if (!isValidPoint(result.point)) {
        throw new Error(
          "Google returned an invalid location.",
        );
      }

      const place: RoutePlace = {
        label: suggestion.label || result.label,
        subtitle: suggestion.subtitle || "",
        fullAddress: result.label || suggestion.fullAddress,
        point: result.point,
        placeId: suggestion.placeId || suggestion.id,
      };

      if (mapPickerOpen) {
        setMapSelectedPlace(place);
        setMapRegion(toRegion(result.point));
        setMapPickerKey((current) => current + 1);

        mapRef.current?.animateToRegion(
          toRegion(result.point),
          350,
        );

        setSearchText("");
        setSuggestions([]);
        sessionTokens.current[editing] =
          createPlacesSessionToken();
      } else {
        commitLocation(editing, place);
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
     OPEN THE FULL-SCREEN MAP PICKER
  ------------------------------------------------------- */

  function openMapPicker(slot: LocationSlot) {
    setEditing(slot);
    setSearchText("");
    setSuggestions([]);
    setLocationError("");
    setMapSelectedPlace(null);

    const savedPlace =
      slot === "pickup" ? pickup : delivery;

    const point =
      savedPlace?.point ||
      devicePoint ||
      {
        lat: NAIROBI_REGION.latitude,
        lng: NAIROBI_REGION.longitude,
      };

    const region = toRegion(point);

    setMapRegion(region);
    setMapPickerKey((current) => current + 1);
    setMapPickerOpen(true);
  }

  function closeMapPicker() {
    setMapPickerOpen(false);
    setMapSelectedPlace(null);
    setSearchText("");
    setSuggestions([]);
    setLocationError("");
    sessionTokens.current[editing] =
      createPlacesSessionToken();
  }

async function confirmMapLocation() {
  const point: GeoPoint = {
    lat: mapRegion.latitude,
    lng: mapRegion.longitude,
  };

  if (!isValidPoint(point)) {
    setLocationError("Choose a valid point on the map.");
    return;
  }

  setLocationError("");

  let place: RoutePlace;

  if (
    mapSelectedPlace &&
    samePoint(mapSelectedPlace.point, point)
  ) {
    place = mapSelectedPlace;
  } else {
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

      if (!result.label?.trim()) {
        throw new Error(
          "Google could not identify an address at this point.",
        );
      }

      place = routePlaceFromAddress(
        result.label,
        point,
        editing === "pickup"
          ? "Pickup location"
          : "Drop-off location",
      );
    } catch (error) {
      setLocationError(
        error instanceof Error
          ? error.message
          : "Could not identify the selected address.",
      );
      return;
    } finally {
      setReverseLoading(false);
    }
  }

  setMapPickerOpen(false);
  setMapSelectedPlace(null);

  commitLocation(editing, place);
}

  /* -------------------------------------------------------
     MAP RECENTER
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

      const region = toRegion(point);

      setMapRegion(region);
      mapRef.current?.animateToRegion(region, 350);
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
    setSearchText("");
    setSuggestions([]);
    setLocationError("");

    sessionTokens.current.pickup =
      createPlacesSessionToken();

    sessionTokens.current.delivery =
      createPlacesSessionToken();
  }

  /* -------------------------------------------------------
     SELECT A RECENT PLACE
  ------------------------------------------------------- */

  function selectRecentPlace(place: RoutePlace) {
    commitLocation(editing, place);
  }

  /* -------------------------------------------------------
     LOCATION ROW
  ------------------------------------------------------- */

  function LocationRow({
    slot,
    place,
  }: {
    slot: LocationSlot;
    place: RoutePlace | null;
  }) {
    const isPickup = slot === "pickup";
    const isActive = editing === slot;

    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setEditing(slot);
          setSearchText("");
          setSuggestions([]);
          setLocationError("");
        }}
        style={[
          styles.locationRow,
          {
            backgroundColor: colors.surfaceElevated,
            borderColor: isActive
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
              isPickup ? colors.blue : colors.amber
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
            {isPickup ? "PICKUP" : "DELIVERY"}
          </Text>

          <Text
            numberOfLines={2}
            style={[
              styles.locationValue,
              { color: colors.text },
            ]}
          >
            {place?.label ||
              (isPickup
                ? "Choose pickup location"
                : "Choose delivery location")}
          </Text>

          {place?.subtitle ? (
            <Text
              numberOfLines={2}
              style={[
                styles.locationSubtitle,
                { color: colors.textMuted },
              ]}
            >
              {place.subtitle}
            </Text>
          ) : null}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isPickup
              ? "Choose pickup on map"
              : "Choose drop-off on map"
          }
          hitSlop={8}
          onPress={() => openMapPicker(slot)}
          style={styles.mapButton}
        >
          <Ionicons
            name="map-outline"
            size={20}
            color={colors.blue}
          />
        </Pressable>
      </Pressable>
    );
  }

  /* -------------------------------------------------------
     SEARCH SUGGESTION
  ------------------------------------------------------- */

  function SuggestionRow({
    item,
  }: {
    item: PlaceSuggestion;
  }) {
    const isResolving = resolvingId === item.id;

    return (
      <Pressable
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
     RECENT PLACE ROW
  ------------------------------------------------------- */

  function RecentPlaceRow({
    place,
  }: {
    place: RoutePlace;
  }) {
    return (
      <Pressable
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

  /* -------------------------------------------------------
     SEARCH CONTENT
  ------------------------------------------------------- */

  const showRecentPlaces =
    searchText.trim().length < 3 &&
    recentPlaces.length > 0;

  const showSuggestions =
    searchText.trim().length >= 3 &&
    suggestions.length > 0;

  /* -------------------------------------------------------
     SCREEN
  ------------------------------------------------------- */

  return (
    <SafeAreaView
      style={[
        common.screen,
        { flex: 1 },
      ]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          common.content,
          { paddingTop: 10, paddingBottom: 36 },
        ]}
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
           onPress={() => router.back()}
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

        <View style={styles.routeCard}>
          <LocationRow
            slot="pickup"
            place={pickup}
          />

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

          <LocationRow
            slot="delivery"
            place={delivery}
          />
        </View>

        <View style={styles.searchSection}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.text },
            ]}
          >
            {editingLabel} location
          </Text>

          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: colors.surfaceElevated,
                borderColor: colors.border,
              },
            ]}
          >
            <Ionicons
              name="search"
              size={20}
              color={colors.textMuted}
            />

            <TextInput
              value={searchText}
              placeholder={`Search ${editingLabel.toLowerCase()} location`}
              placeholderTextColor={colors.textMuted}
              autoCorrect={false}
              returnKeyType="search"
              style={[
                styles.searchInput,
                { color: colors.text },
              ]}
            />

            {searchLoading ? (
              <ActivityIndicator
                size="small"
                color={colors.blue}
              />
            ) : searchText ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                onPress={() => {
                  setSearchText("");
                  setSuggestions([]);
                  setLocationError("");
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

          {locationError ? (
            <Text
              accessibilityRole="alert"
              style={[
                styles.errorText,
                { color: colors.red },
              ]}
            >
              {locationError}
            </Text>
          ) : null}

          {showSuggestions ? (
            <View
              style={[
                styles.listCard,
                {
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.border,
                },
              ]}
            >
              {suggestions.map((item) => (
                <SuggestionRow
                  key={item.id}
                  item={item}
                />
              ))}
            </View>
          ) : null}

          {showRecentPlaces ? (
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
                  size={17}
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
                {recentPlaces.map((place, index) => (
                  <RecentPlaceRow
                    key={`${place.point.lat}-${place.point.lng}-${index}`}
                    place={place}
                  />
                ))}
              </View>
            </View>
          ) : null}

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
        </View>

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

        <Text
          style={[
            styles.mapHint,
            { color: colors.textMuted },
          ]}
        >
          Select a suggestion, choose a recent place, or use the map to set either location.
        </Text>
      </ScrollView>

      {/* ---------------------------------------------------
          FULL-SCREEN GOOGLE MAP PICKER
      --------------------------------------------------- */}

      {mapPickerOpen ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              zIndex: 100,
              elevation: 100,
              backgroundColor: colors.paper,
            },
          ]}
        >
          <SafeAreaView
            style={[
              styles.mapScreen,
              { backgroundColor: colors.paper },
            ]}
          >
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

            <View style={styles.mapArea}>
              <MapView
                key={mapPickerKey}
                ref={mapRef}
                provider={PROVIDER_GOOGLE}
                style={StyleSheet.absoluteFill}
                initialRegion={mapRegion}
                mapType="standard"
                showsCompass={false}
                showsMyLocationButton={false}
                showsUserLocation={Boolean(devicePoint)}
                showsBuildings
                toolbarEnabled={false}
                rotateEnabled={false}
                pitchEnabled={false}
                onRegionChangeComplete={(region) => {
                  setMapRegion(region);

                  if (
                    mapSelectedPlace &&
                    !samePoint(
                      mapSelectedPlace.point,
                      {
                        lat: region.latitude,
                        lng: region.longitude,
                      },
                    )
                  ) {
                    setMapSelectedPlace(null);
                  }
                }}
              />

              {/* Fixed centre pin */}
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

              {/* Search overlay */}
              <View style={styles.mapSearchArea}>
                <View
                  style={[
                    styles.searchBox,
                    styles.mapSearchBox,
                    {
                      backgroundColor: colors.surfaceElevated,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Ionicons
                    name="search"
                    size={19}
                    color={colors.textMuted}
                  />

                  <TextInput
                    value={searchText}
                    placeholder="Search a building, road or place"
                    placeholderTextColor={colors.textMuted}
                    autoCorrect={false}
                    returnKeyType="search"
                    style={[
                      styles.searchInput,
                      { color: colors.text },
                    ]}
                  />

                  {searchLoading ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.blue}
                    />
                  ) : searchText ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        setSearchText("");
                        setSuggestions([]);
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

                {showSuggestions ? (
                  <View
                    style={[
                      styles.listCard,
                      styles.mapSuggestionCard,
                      {
                        backgroundColor: colors.surfaceElevated,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <ScrollView
                      keyboardShouldPersistTaps="handled"
                      nestedScrollEnabled
                    >
                      {suggestions.map((item) => (
                        <SuggestionRow
                          key={item.id}
                          item={item}
                        />
                      ))}
                    </ScrollView>
                  </View>
                ) : null}
              </View>

              {/* Current location recenter */}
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

            <View
              style={[
                styles.mapBottomSheet,
                {
                  backgroundColor: colors.surfaceElevated,
                  borderColor: colors.border,
                },
              ]}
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
                numberOfLines={2}
                style={[
                  styles.mapConfirmSubtitle,
                  { color: colors.textMuted },
                ]}
              >
                {mapSelectedPlace?.fullAddress ||
                  "Move the map until the pin is at the exact location."}
              </Text>

              {locationError ? (
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.red },
                  ]}
                >
                  {locationError}
                </Text>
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
    <ActivityIndicator
      size="small"
      color="#FFFFFF"
    />
  ) : (
    <>
      <Text style={styles.confirmMapButtonText}>
        Confirm {editing === "pickup" ? "pickup" : "drop-off"} spot
      </Text>

      <Ionicons
        name="checkmark"
        size={20}
        color="#FFFFFF"
      />
    </>
  )}
</Pressable>
            </View>
          </SafeAreaView>
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    marginBottom: 20,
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
    marginBottom: 25,
  },
  locationRow: {
    minHeight: 83,
    borderRadius: 17,
    borderWidth: 1.5,
    paddingHorizontal: 13,
    paddingVertical: 12,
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
    gap: 3,
  },
  locationLabel: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.9,
  },
  locationValue: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "800",
  },
  locationSubtitle: {
    fontSize: 11,
    lineHeight: 15,
  },
  mapButton: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  connector: {
    height: 43,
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
  searchSection: {
    gap: 12,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "900",
  },
  searchBox: {
    minHeight: 53,
    paddingHorizontal: 14,
    borderRadius: 15,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    height: 50,
    paddingVertical: 0,
    fontSize: 14,
    fontWeight: "600",
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  listCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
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
    marginTop: 5,
  },
  recentHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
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
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 8,
  },
  loadingText: {
    fontSize: 12,
    fontWeight: "600",
  },
  completeCard: {
    minHeight: 48,
    marginTop: 20,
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
  mapHint: {
    fontSize: 11,
    lineHeight: 17,
    marginTop: 18,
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
  mapSearchArea: {
    position: "absolute",
    top: 12,
    left: 13,
    right: 13,
    gap: 8,
  },
  mapSearchBox: {
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  mapSuggestionCard: {
    maxHeight: 255,
    elevation: 5,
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
  mapBottomSheet: {
    paddingHorizontal: 17,
    paddingTop: 16,
    paddingBottom: 12,
    borderTopWidth: 1,
    gap: 8,
  },
  mapConfirmTitle: {
    fontSize: 16,
    fontWeight: "900",
  },
  mapConfirmSubtitle: {
    fontSize: 12,
    lineHeight: 18,
    minHeight: 18,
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
