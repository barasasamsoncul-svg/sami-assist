import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Text,
  View,
} from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { apiRequest, dispatchGet, locationGet } from "@/api";
import { useSaMiTheme } from "@/theme";
import { useCustomerErrandLifecycle } from "@/features/errands/useCustomerErrandLifecycle";

type Point = { latitude: number; longitude: number };
type ErrandData = {
  id: string; public_code: string; status: string; category: string; title: string;
  pickup_location?: string | null; destination_location?: string | null;
  pickup_latitude?: string | number | null; pickup_longitude?: string | number | null;
  destination_latitude?: string | number | null; destination_longitude?: string | number | null;
};
type DetailResponse = { errand: ErrandData };
type LiveLocationResponse = { location: null | { latitude: number; longitude: number; capturedAt: string; accuracyMeters: number | null; headingDegrees: number | null; speedMetersPerSecond: number | null } };
type RouteResponse = { route: { coordinates: [number, number][]; distanceKm?: number; durationSeconds?: number } };
const asNumber = (value: string | number | null | undefined) => { const n = Number(value); return Number.isFinite(n) ? n : null; };
const COLLAPSED_SHEET_RATIO = 0.4;
const EXPANDED_SHEET_RATIO = 0.9;
export default function CustomerLiveTrackingScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id || "";
  const { colors, common, spacing, isDark } = useSaMiTheme();
  const lifecycle = useCustomerErrandLifecycle({ errandId: id, pollingInterval: 5000 });
  const mapRef = useRef<MapView | null>(null);
  const framed = useRef(false);
  const [errand, setErrand] = useState<ErrandData | null>(null);
  const [route, setRoute] = useState<Point[]>([]);
  const [runner, setRunner] = useState<Point | null>(null);
  const [runnerCapturedAt, setRunnerCapturedAt] = useState<string | null>(null);
  const [routeMetrics, setRouteMetrics] = useState<{ distanceKm: number | null; durationSeconds: number | null }>({ distanceKm: null, durationSeconds: null });
  const [loading, setLoading] = useState(true);
  const [locationLoading, setLocationLoading] = useState(false);
  const [error, setError] = useState("");
  const [viewportHeight, setViewportHeight] = useState(0);
const [sheetExpanded, setSheetExpanded] = useState(false);

const sheetHeight = useRef(new Animated.Value(0)).current;
const sheetHeightRef = useRef(0);
const sheetStartHeightRef = useRef(0);
const sheetExpandedRef = useRef(false);

const collapsedSheetHeight =
  viewportHeight * COLLAPSED_SHEET_RATIO;

const expandedSheetHeight =
  viewportHeight * EXPANDED_SHEET_RATIO;

// Recalculate the panel when the available screen area changes.
// This also handles orientation and safe-area layout changes.
useEffect(() => {
  if (viewportHeight <= 0) return;

  const targetHeight = viewportHeight * (
    sheetExpandedRef.current
      ? EXPANDED_SHEET_RATIO
      : COLLAPSED_SHEET_RATIO
  );

  sheetHeight.stopAnimation();
  sheetHeightRef.current = targetHeight;
  sheetHeight.setValue(targetHeight);
}, [viewportHeight, sheetHeight]);

const snapSheet = useCallback(
  (expand: boolean) => {
    if (viewportHeight <= 0) return;

    const targetHeight = viewportHeight * (
      expand
        ? EXPANDED_SHEET_RATIO
        : COLLAPSED_SHEET_RATIO
    );

    sheetExpandedRef.current = expand;
    sheetHeightRef.current = targetHeight;
    setSheetExpanded(expand);

    Animated.spring(sheetHeight, {
      toValue: targetHeight,
      useNativeDriver: false,
      damping: 30,
      stiffness: 240,
      mass: 0.8,
    }).start();
  },
  [viewportHeight, sheetHeight],
);

const sheetPanResponder = useMemo(
  () =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,

      onMoveShouldSetPanResponder: (_, gesture) =>
        Math.abs(gesture.dy) > 6 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx),

      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        Math.abs(gesture.dy) > 6 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx),

      onPanResponderGrant: () => {
        sheetHeight.stopAnimation();
        sheetStartHeightRef.current = sheetHeightRef.current;
      },

      onPanResponderMove: (_, gesture) => {
        const nextHeight = Math.max(
          collapsedSheetHeight,
          Math.min(
            expandedSheetHeight,
            sheetStartHeightRef.current - gesture.dy,
          ),
        );

        sheetHeightRef.current = nextHeight;
        sheetHeight.setValue(nextHeight);
      },

      onPanResponderRelease: (_, gesture) => {
        const midpoint =
          viewportHeight *
          ((COLLAPSED_SHEET_RATIO + EXPANDED_SHEET_RATIO) / 2);

        const expand =
          gesture.vy < -0.45
            ? true
            : gesture.vy > 0.45
              ? false
              : sheetHeightRef.current >= midpoint;

        snapSheet(expand);
      },

      onPanResponderTerminate: () => {
        const midpoint =
          viewportHeight *
          ((COLLAPSED_SHEET_RATIO + EXPANDED_SHEET_RATIO) / 2);

        snapSheet(sheetHeightRef.current >= midpoint);
      },
    }),
  [
    collapsedSheetHeight,
    expandedSheetHeight,
    viewportHeight,
    sheetHeight,
    snapSheet,
  ],
);
  const pickup = useMemo<Point | null>(() => {
    const latitude = asNumber(errand?.pickup_latitude); const longitude = asNumber(errand?.pickup_longitude);
    return latitude === null || longitude === null ? null : { latitude, longitude };
  }, [errand?.pickup_latitude, errand?.pickup_longitude]);
  const destination = useMemo<Point | null>(() => {
    const latitude = asNumber(errand?.destination_latitude); const longitude = asNumber(errand?.destination_longitude);
    return latitude === null || longitude === null ? null : { latitude, longitude };
  }, [errand?.destination_latitude, errand?.destination_longitude]);

  const loadErrand = useCallback(async () => {
    if (!id) return;
    try {
      const response = await dispatchGet<DetailResponse>("errandDetail", { id });
      setErrand(response.errand);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the delivery route."); }
    finally { setLoading(false); }
  }, [id]);

  useEffect(() => { void loadErrand(); }, [loadErrand]);
  useEffect(() => {
    if (!pickup || !destination) { setRoute([]); return; }
    let active = true;
    locationGet<RouteResponse>({ action: "route", fromLat: String(pickup.latitude), fromLng: String(pickup.longitude), toLat: String(destination.latitude), toLng: String(destination.longitude) })
      .then((response) => {
        if (!active) return;
        const points = (response.route.coordinates || []).map(([latitude, longitude]) => ({ latitude, longitude }));
        setRoute(points);
        setRouteMetrics({ distanceKm: response.route.distanceKm ?? null, durationSeconds: response.route.durationSeconds ?? null });
      })
      .catch(() => { if (active) { setRoute([]); setRouteMetrics({ distanceKm: null, durationSeconds: null }); } });
    return () => { active = false; };
  }, [pickup?.latitude, pickup?.longitude, destination?.latitude, destination?.longitude]);

  const refreshRunnerLocation = useCallback(async () => {
    if (!id || !["accepted", "in_progress", "completion_submitted"].includes(lifecycle.status || "")) return;
    setLocationLoading(true);
    try {
      const response = await apiRequest<LiveLocationResponse>(`/api/customer/errands/${encodeURIComponent(id)}/runner-location`);
      if (response.location) {
        setRunner({ latitude: response.location.latitude, longitude: response.location.longitude });
        setRunnerCapturedAt(response.location.capturedAt);
      } else {
        setRunner(null);
        setRunnerCapturedAt(null);
      }
    } catch { /* retain last known fresh marker; endpoint enforces freshness */ }
    finally { setLocationLoading(false); }
  }, [id, lifecycle.status]);

  useEffect(() => {
    if (!["accepted", "in_progress", "completion_submitted"].includes(lifecycle.status || "")) return;
    void refreshRunnerLocation();
    const timer = setInterval(() => { void refreshRunnerLocation(); }, 4000);
    return () => clearInterval(timer);
  }, [refreshRunnerLocation, lifecycle.status]);

  useEffect(() => {
    if (!lifecycle.lifecycle || !lifecycle.status) return;
    if (["cancelled", "disputed", "completed"].includes(lifecycle.status)) {
      router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never);
    }
  }, [id, lifecycle.lifecycle, lifecycle.status]);

  function frameRoute() {
    const points = [...(route.length ? route : []), ...(pickup ? [pickup] : []), ...(destination ? [destination] : [])];
    if (!points.length || !mapRef.current) return;
    if (points.length === 1) {
      mapRef.current.animateToRegion({ ...points[0], latitudeDelta: 0.02, longitudeDelta: 0.02 }, 350);
      return;
    }
    mapRef.current.fitToCoordinates(points, { edgePadding: { top: 130, right: 70, bottom: 260, left: 70 }, animated: true });
  }
  useEffect(() => { if (!framed.current && route.length > 1) { framed.current = true; frameRoute(); } }, [route.length]);

  const stageTitle = lifecycle.runner?.errandStage ? lifecycle.runner.errandStage.replaceAll("_", " ").replace(/\\b\\w/g, (letter) => letter.toUpperCase()) : "Runner accepted";
  const distanceText = routeMetrics.distanceKm !== null ? `${routeMetrics.distanceKm.toFixed(1)} km route` : "Route confirmed";
  const etaText = routeMetrics.durationSeconds !== null ? ` · about ${Math.max(1, Math.round(routeMetrics.durationSeconds / 60))} min` : "";
  const mapStyle: any[] = isDark ? [
    { elementType: "geometry", stylers: [{ color: "#18283B" }] },
    { elementType: "labels.text.fill", stylers: [{ color: "#A9B8CC" }] },
    { elementType: "labels.text.stroke", stylers: [{ color: "#18283B" }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: "#30445D" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: "#0B1728" }] },
  ] : [
    { elementType: "geometry", stylers: [{ color: "#F1F5FA" }] },
    { elementType: "labels.text.fill", stylers: [{ color: "#53657B" }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: "#FFFFFF" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: "#DDEAF7" }] },
  ];

  if (loading && !errand) return <SafeAreaView style={common.screen}><ActivityIndicator style={{ flex: 1 }} color={colors.blue} /></SafeAreaView>;
  if (!errand) return <SafeAreaView style={common.screen}><Text style={common.error}>{error || "Delivery details are unavailable."}</Text></SafeAreaView>;

  return (
    <SafeAreaView style={[common.screen, { backgroundColor: colors.paper }]}>
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
      <View
  style={{ flex: 1 }}
  onLayout={(event) => {
    const measuredHeight = event.nativeEvent.layout.height;

    setViewportHeight((previous) =>
      Math.abs(previous - measuredHeight) < 1
        ? previous
        : measuredHeight,
    );
  }}
>
        <MapView
          ref={mapRef}
          provider={PROVIDER_GOOGLE}
          style={{ flex: 1 }}
          initialRegion={{ latitude: pickup?.latitude ?? -1.286389, longitude: pickup?.longitude ?? 36.817223, latitudeDelta: 0.04, longitudeDelta: 0.04 }}
          customMapStyle={mapStyle}
          mapType="standard"
          rotateEnabled
          pitchEnabled={false}
          zoomEnabled
          scrollEnabled
          loadingEnabled
          showsCompass={false}
          showsMyLocationButton={false}
          toolbarEnabled={false}
          onMapReady={() => { if (route.length > 1) { framed.current = true; frameRoute(); } }}
        >
          {pickup ? <Marker coordinate={pickup} title="Pickup" description={errand.pickup_location || "Pickup location"} pinColor={colors.blue} /> : null}
          {destination ? <Marker coordinate={destination} title="Destination" description={errand.destination_location || "Drop-off location"} pinColor={colors.amber} /> : null}
          {runner ? <Marker coordinate={runner} title={lifecycle.runner?.fullName || "SaMi Runner"} description="Live Runner location" pinColor={colors.green} /> : null}
          {route.length > 1 ? <Polyline coordinates={route} strokeColor={colors.blue} strokeWidth={5} lineCap="round" lineJoin="round" /> : null}
        </MapView>

        <Pressable onPress={() => router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never)} style={{ position: "absolute", top: spacing.md, left: spacing.md, width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border }}>
          <Ionicons name="arrow-back" size={21} color={colors.text} />
        </Pressable>
<Animated.View
  style={{
    position: "absolute",
    right: spacing.md,
    bottom: Animated.add(sheetHeight, spacing.md),
  }}
>
  <Pressable
    accessibilityRole="button"
    accessibilityLabel="Recenter tracking map"
    onPress={frameRoute}
    style={{
      width: spacing.xxl * 2,
      height: spacing.xxl * 2,
      borderRadius: spacing.xxl,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    }}
  >
    <Ionicons
      name="locate-outline"
      size={21}
      color={colors.blue}
    />
  </Pressable>
</Animated.View>

     <Animated.View
  style={{
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: sheetHeight,
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: spacing.xxl,
    borderTopRightRadius: spacing.xxl,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingBottom: spacing.md,
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: spacing.md,
    elevation: 8,
    overflow: "hidden",
  }}
>
  {/* DRAG HANDLE */}
  <View
    {...sheetPanResponder.panHandlers}
    style={{
      alignItems: "center",
      paddingTop: spacing.sm,
      paddingBottom: spacing.md,
    }}
  >
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        sheetExpanded
          ? "Collapse tracking details"
          : "Expand tracking details"
      }
      accessibilityState={{ expanded: sheetExpanded }}
      onPress={() => snapSheet(!sheetExpanded)}
      hitSlop={spacing.md}
      style={{
        paddingHorizontal: spacing.xxl,
        paddingVertical: spacing.xs,
      }}
    >
      <View
        style={{
          width: spacing.xxl * 2,
          height: spacing.xs,
          borderRadius: spacing.xs,
          backgroundColor: colors.border,
        }}
      />
    </Pressable>
  </View>

  {/* SCROLLABLE PANEL CONTENT */}
  <ScrollView
    style={{ flex: 1 }}
    contentContainerStyle={{
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.xxl,
      gap: spacing.md,
    }}
    showsVerticalScrollIndicator={false}
    nestedScrollEnabled
  >
    {/* Existing tracking information goes here.
        We will replace it with the lifecycle-specific
        Bolt-style content in Step 2. */}
  </ScrollView>
</Animated.View>
      </View>
    </SafeAreaView>
  );
}