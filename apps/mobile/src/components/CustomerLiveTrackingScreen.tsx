import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, SafeAreaView, StatusBar, Text, View } from "react-native";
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
      <View style={{ flex: 1 }}>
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
        <Pressable onPress={frameRoute} style={{ position: "absolute", right: spacing.md, bottom: 260, width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center", backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border }}>
          <Ionicons name="locate-outline" size={21} color={colors.blue} />
        </Pressable>

        <View style={{ position: "absolute", left: spacing.md, right: spacing.md, bottom: spacing.md, backgroundColor: colors.surfaceElevated, borderRadius: 24, padding: spacing.lg, borderWidth: 1, borderColor: colors.border, gap: spacing.md, shadowColor: "#000000", shadowOpacity: 0.12, shadowRadius: 14, elevation: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <View style={{ width: 44, height: 44, borderRadius: 15, backgroundColor: "#000535", alignItems: "center", justifyContent: "center" }}><Text style={{ color: "#FFFFFF", fontWeight: "900" }}>SaMi</Text></View>
            <View style={{ flex: 1, gap: 2 }}><Text style={common.eyebrow}>LIVE TRACKING</Text><Text style={{ color: colors.text, fontSize: 16, fontWeight: "900" }}>{lifecycle.runner?.fullName || "Your Runner"}</Text></View>
            <View style={[common.pill, { backgroundColor: colors.successSoft }]}><Text style={{ color: colors.success, fontSize: 11, fontWeight: "900" }}>ACCEPTED</Text></View>
          </View>
          <Text style={{ color: colors.text, fontSize: 15, fontWeight: "800" }}>{stageTitle}</Text>
          <Text style={common.subtitle}>{distanceText}{etaText}</Text>
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Pressable onPress={() => router.push({ pathname: "/(app)/account/support", params: { errandId: id } } as never)} style={[common.secondaryButton, { flex: 1 }]}><Text style={common.secondaryButtonText}>Get support</Text></Pressable>
            <Pressable onPress={() => router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never)} style={[common.primaryButton, { flex: 1 }]}><Text style={common.primaryButtonText}>Errand details</Text></Pressable>
          </View>
          {runnerCapturedAt ? <Text style={{ color: colors.textMuted, fontSize: 10, textAlign: "center" }}>Runner location updated {new Date(runnerCapturedAt).toLocaleTimeString()}</Text> : <Text style={{ color: colors.textMuted, fontSize: 10, textAlign: "center" }}>{locationLoading ? "Updating Runner location…" : "Waiting for the next fresh Runner location"}</Text>}
          {error ? <Text style={common.error}>{error}</Text> : null}
        </View>
      </View>
    </SafeAreaView>
  );
}
