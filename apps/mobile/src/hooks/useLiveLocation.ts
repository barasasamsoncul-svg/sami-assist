
import { useCallback, useEffect, useRef, useState } from "react";
import * as Location from "expo-location";

import { locationGet } from "@/api";

export type LiveLocationPoint = {
  lat: number;
  lng: number;
};

export type LiveLocationSnapshot = {
  point: LiveLocationPoint;
  label: string;
  capturedAt: number;
};

function distanceMeters(a: LiveLocationPoint, b: LiveLocationPoint) {
  const radians = (value: number) => (value * Math.PI) / 180;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) *
      Math.cos(radians(b.lat)) *
      Math.sin(dLng / 2) ** 2;

  const safeH = Math.min(1, Math.max(0, h));

  return (
    6371000 *
    2 *
    Math.atan2(Math.sqrt(safeH), Math.sqrt(1 - safeH))
  );
}

export function useLiveLocation(enabled: boolean) {
  const [point, setPoint] = useState<LiveLocationPoint | null>(null);
  const [snapshot, setSnapshot] = useState<LiveLocationSnapshot | null>(null);
  const [error, setError] = useState("");
  const [isLocating, setIsLocating] = useState(true);
  const [isResolvingAddress, setIsResolvingAddress] = useState(false);

  const activeRef = useRef(false);
  const refreshingRef = useRef(false);
  const latestPointRef = useRef<LiveLocationPoint | null>(null);
  const latestSnapshotRef = useRef<LiveLocationSnapshot | null>(null);

  const lastLookupRef = useRef<{
    point: LiveLocationPoint;
    at: number;
  } | null>(null);

  const sequenceRef = useRef(0);

  // Resolve GPS coordinates into a readable street or nearby address.
  const resolveAddress = useCallback(
    async (
      currentPoint: LiveLocationPoint,
      force = false,
    ): Promise<LiveLocationSnapshot | null> => {
      const previous = lastLookupRef.current;
      const now = Date.now();

      // Avoid unnecessary reverse-geocoding requests.
      if (!force && previous) {
        const elapsed = now - previous.at;
        const moved = distanceMeters(previous.point, currentPoint);

        if (elapsed < 20_000 || moved < 60) {
          return null;
        }
      }

      lastLookupRef.current = {
        point: currentPoint,
        at: now,
      };

      const sequence = ++sequenceRef.current;

      setIsResolvingAddress(true);

      try {
        const result = await locationGet<{
          point: LiveLocationPoint;
          label: string;
        }>({
          action: "reverse",
          lat: String(currentPoint.lat),
          lng: String(currentPoint.lng),
        });

        // Ignore responses belonging to an older location request.
        if (
          !activeRef.current ||
          sequence !== sequenceRef.current
        ) {
          return null;
        }

        const label = result.label?.trim();

        if (
          !label ||
          [
            "current location",
            "finding current location",
            "selected location",
          ].includes(label.toLowerCase())
        ) {
          throw new Error(
            "A readable address could not be resolved.",
          );
        }

        const resolved: LiveLocationSnapshot = {
          point: currentPoint,
          label,
          capturedAt: Date.now(),
        };

        latestSnapshotRef.current = resolved;

        setSnapshot(resolved);
        setError("");

        return resolved;
      } catch (cause) {
        if (sequence === sequenceRef.current) {
          lastLookupRef.current = null;
        }

        throw cause;
      } finally {
        // Only the latest request controls the loading indicator.
        if (sequence === sequenceRef.current) {
          setIsResolvingAddress(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!enabled) {
      activeRef.current = false;
      return;
    }

    let active = true;
    let removeWatch: (() => void) | null = null;

    activeRef.current = true;
    setIsLocating(true);
    setError("");

    function acceptPosition(
      position: Location.LocationObject,
      forceAddress = false,
    ) {
      if (!active) return;

      const currentPoint: LiveLocationPoint = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };

      if (
        !Number.isFinite(currentPoint.lat) ||
        !Number.isFinite(currentPoint.lng)
      ) {
        return;
      }

      latestPointRef.current = currentPoint;

      setPoint(currentPoint);
      setIsLocating(false);

      if (refreshingRef.current) return;

      void resolveAddress(currentPoint, forceAddress).catch(
        (cause) => {
          if (active && !latestSnapshotRef.current) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Could not resolve your current address.",
            );
          }
        },
      );
    }

    async function startTracking() {
      const permission =
        await Location.getForegroundPermissionsAsync();

      if (!active) return;

      if (!permission.granted) {
        throw new Error(
          "SaMi location access is disabled. Enable location access in your device settings.",
        );
      }

      let hasCachedPosition = false;

      // First use a recent cached GPS position when available.
      // This allows the route screen to populate without waiting
      // for a completely new GPS fix.
      try {
        const cached =
          await Location.getLastKnownPositionAsync({
            maxAge: 60_000,
            requiredAccuracy: 100,
          });

        if (active && cached) {
          hasCachedPosition = true;
          acceptPosition(cached, true);
        }
      } catch {
        // Continue to obtain a fresh GPS position.
      }

      // Watch for position updates while the route screen is active.
      try {
        const subscription = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 10_000,
            distanceInterval: 25,
          },
          (position) => acceptPosition(position),
        );

        if (!active) {
          subscription.remove();
          return;
        }

        removeWatch = () => subscription.remove();
      } catch {
        // The fresh GPS request below is still attempted.
      }

      // Obtain a fresh position without unnecessarily waiting
      // for the highest GPS accuracy during initial screen loading.
      try {
        const fresh =
          await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });

        if (active) {
          acceptPosition(fresh, !hasCachedPosition);
        }
      } catch (cause) {
        if (active) {
          setIsLocating(false);

          if (!latestPointRef.current) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Could not determine your current position.",
            );
          }
        }
      }
    }

    void startTracking().catch((cause) => {
      if (active) {
        setIsLocating(false);

        setError(
          cause instanceof Error
            ? cause.message
            : "Could not start location tracking.",
        );
      }
    });

    return () => {
      active = false;
      activeRef.current = false;

      // Invalidate any outstanding reverse-geocoding response.
      sequenceRef.current += 1;

      removeWatch?.();
    };
  }, [enabled, resolveAddress]);

  // Explicit refresh uses high GPS accuracy.
  const refresh = useCallback(
    async (): Promise<LiveLocationSnapshot> => {
      const permission =
        await Location.getForegroundPermissionsAsync();

      if (!permission.granted) {
        throw new Error(
          "SaMi cannot access your current location. Check location permission in device settings.",
        );
      }

      refreshingRef.current = true;

      try {
        const position =
          await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.High,
          });

        const currentPoint: LiveLocationPoint = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };

        latestPointRef.current = currentPoint;

        setPoint(currentPoint);
        setIsLocating(false);

        const resolved = await resolveAddress(
          currentPoint,
          true,
        );

        if (!resolved) {
          throw new Error(
            "SaMi could not verify your latest address. Please try again.",
          );
        }

        return resolved;
      } finally {
        refreshingRef.current = false;
      }
    },
    [resolveAddress],
  );

  return {
    point,
    snapshot,
    error,
    refresh,
    isLocating,
    isResolvingAddress,
  };
}
