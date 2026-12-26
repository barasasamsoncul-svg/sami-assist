import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE, type Region } from "react-native-maps";
import { Ionicons } from "@expo/vector-icons";

import { locationGet } from "@/api";
import { useSaMiTheme } from "@/theme";

export type HistoricalMapPoint = { lat: number; lng: number };
export type HistoricalMapStop = HistoricalMapPoint & { label: string };

type RouteResponse = {
  route?: {
    coordinates?: [number, number][];
  };
};

type Props = {
  pickup: HistoricalMapPoint | null;
  destination: HistoricalMapPoint | null;
  stops: HistoricalMapStop[];
  distanceLabel?: string | null;
  height?: number;
};

const NAIROBI = { latitude: -1.286389, longitude: 36.817223 };
const coordinate = (point: HistoricalMapPoint) => ({
  latitude: point.lat,
  longitude: point.lng,
});

export default function CustomerErrandRouteOverview({
  pickup,
  destination,
  stops,
  distanceLabel,
  height = 220,
}: Props) {
  const { colors } = useSaMiTheme();
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [route, setRoute] = useState<[number, number][]>([]);
  const [routeLoading, setRouteLoading] = useState(false);

  const orderedPoints = useMemo(
    () => [
      ...(pickup ? [pickup] : []),
      ...stops,
      ...(destination ? [destination] : []),
    ],
    [pickup, destination, stops],
  );

  const initialRegion = useMemo<Region>(() => {
    const first = orderedPoints[0];
    const center = first ? coordinate(first) : NAIROBI;
    return { ...center, latitudeDelta: 0.035, longitudeDelta: 0.035 };
  }, [orderedPoints]);

  useEffect(() => {
    let active = true;

    if (orderedPoints.length < 2) {
      setRoute([]);
      setRouteLoading(false);
      return () => { active = false; };
    }

    setRouteLoading(true);
    const loadRoute = async () => {
      try {
        const legs = await Promise.all(
          orderedPoints.slice(1).map((point, index) => {
            const from = orderedPoints[index];
            return locationGet<RouteResponse>({
              action: "route",
              fromLat: String(from.lat),
              fromLng: String(from.lng),
              toLat: String(point.lat),
              toLng: String(point.lng),
            });
          }),
        );

        const coordinates = legs.flatMap((leg, index) => {
          const part = leg.route?.coordinates ?? [];
          return index === 0 ? part : part.slice(1);
        });

        if (active) {
          setRoute(coordinates.length > 1 ? coordinates : []);
        }
      } catch {
        if (active) {
          setRoute([]);
        }
      } finally {
        if (active) setRouteLoading(false);
      }
    };

    void loadRoute();
    return () => { active = false; };
  }, [orderedPoints]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const points = route.length > 1
      ? route.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))
      : orderedPoints.map(coordinate);

    if (points.length > 1) {
      mapRef.current.fitToCoordinates(points, {
        edgePadding: { top: 48, right: 44, bottom: 48, left: 44 },
        animated: false,
      });
    } else if (points.length === 1) {
      mapRef.current.setCamera({
        center: points[0],
        zoom: 14,
      });
    }
  }, [mapReady, orderedPoints, route]);

  const lineCoordinates = route.length > 1
    ? route.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))
    : [];

  if (!pickup && !destination) {
    return (
      <View style={[styles.unavailable, { backgroundColor: colors.mapBackground, height }]}>
        <Ionicons name="map-outline" size={28} color={colors.muted} />
        <Text style={{ color: colors.muted, fontSize: 12, fontWeight: "700" }}>
          Route overview is unavailable for this errand.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.wrapper, { borderColor: colors.border }]}>
      <View style={{ height, overflow: "hidden" }}>
        <MapView
          ref={mapRef}
          provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
          style={{ flex: 1, backgroundColor: colors.mapBackground }}
          initialRegion={initialRegion}
          mapType="standard"
          onMapReady={() => setMapReady(true)}
          scrollEnabled={false}
          zoomEnabled={false}
          zoomTapEnabled={false}
          rotateEnabled={false}
          pitchEnabled={false}
          toolbarEnabled={false}
          showsCompass={false}
          showsScale={false}
          showsBuildings={false}
          showsTraffic={false}
          showsUserLocation={false}
          showsMyLocationButton={false}
          moveOnMarkerPress={false}
          loadingEnabled
          loadingBackgroundColor={colors.mapBackground}
          loadingIndicatorColor={colors.blue}
        >
          {pickup ? (
            <Marker
              coordinate={coordinate(pickup)}
              title="Pickup"
              tracksViewChanges={false}
              pinColor={colors.green}
            />
          ) : null}
          {stops.map((stop, index) => (
            <Marker
              key={stop.label + "-" + index}
              coordinate={coordinate(stop)}
              title={stop.label}
              description={"Stop " + (index + 1)}
              tracksViewChanges={false}
              pinColor={colors.amber}
            />
          ))}
          {destination ? (
            <Marker
              coordinate={coordinate(destination)}
              title="Destination"
              tracksViewChanges={false}
              pinColor={colors.navy}
            />
          ) : null}
          {lineCoordinates.length > 1 ? (
            <Polyline
              coordinates={lineCoordinates}
              strokeColor={colors.green}
              strokeWidth={5}
              lineCap="round"
              lineJoin="round"
            />
          ) : null}
        </MapView>

        {distanceLabel ? (
          <View pointerEvents="none" style={[styles.distancePill, { backgroundColor: colors.surface }]}>
            <Ionicons name="car-outline" size={15} color={colors.text} />
            <Text style={{ color: colors.text, fontSize: 11, fontWeight: "800" }}>
              {distanceLabel}
            </Text>
          </View>
        ) : null}

        {routeLoading ? (
          <View pointerEvents="none" style={[styles.loadingPill, { backgroundColor: colors.surface }]}>
            <ActivityIndicator size="small" color={colors.blue} />
            <Text style={{ color: colors.textMuted, fontSize: 10, fontWeight: "700" }}>
              Preparing route
            </Text>
          </View>
        ) : null}
      </View>
      <View style={[styles.legend, { backgroundColor: colors.surface }]}>
        <View style={styles.legendItem}>
          <View style={[styles.markerDot, { backgroundColor: colors.green }]} />
          <Text style={{ color: colors.textMuted, fontSize: 10 }}>Pickup</Text>
        </View>
        {stops.length ? (
          <View style={styles.legendItem}>
            <View style={[styles.markerDot, { backgroundColor: colors.amber }]} />
            <Text style={{ color: colors.textMuted, fontSize: 10 }}>Stops</Text>
          </View>
        ) : null}
        <View style={styles.legendItem}>
          <View style={[styles.markerDot, { backgroundColor: colors.navy }]} />
          <Text style={{ color: colors.textMuted, fontSize: 10 }}>Destination</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    overflow: "hidden",
    borderRadius: 18,
    borderWidth: 1,
    backgroundColor: "#FFFFFF",
  },
  unavailable: {
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    padding: 20,
  },
  distancePill: {
    position: "absolute",
    top: 12,
    left: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 22,
    paddingHorizontal: 11,
    paddingVertical: 8,
    elevation: 2,
  },
  loadingPill: {
    position: "absolute",
    bottom: 10,
    right: 10,
    borderRadius: 18,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  legend: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 22,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  markerDot: { width: 8, height: 8, borderRadius: 4 },
});
