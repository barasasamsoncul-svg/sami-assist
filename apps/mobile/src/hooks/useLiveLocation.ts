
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

  return 6371000 * 2 * Math.atan2(
    Math.sqrt(safeH),
    Math.sqrt(1 - safeH),
  );
}

export function useLiveLocation(enabled: boolean) {
  const [point, setPoint] = useState<LiveLocationPoint | null>(null);
  const [snapshot, setSnapshot] = useState<LiveLocationSnapshot | null>(null);
  const [error, setError] = useState("");

  const activeRef = useRef(false);
  const refreshingRef = useRef(false);
  const latestPointRef = useRef<LiveLocationPoint | null>(null);
  const latestSnapshotRef = useRef<LiveLocationSnapshot | null>(null);
  const lastLookupRef = useRef<{
    point: LiveLocationPoint;
    at: number;
  } | null>(null);
  const sequenceRef = useRef(0);

  const resolveAddress = useCallback(
    async (
      currentPoint: LiveLocationPoint,
      force = false,
    ): Promise<LiveLocationSnapshot | null> => {
      const previous = lastLookupRef.current;
      const now = Date.now();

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

      try {
        const result = await locationGet<{
          point: LiveLocationPoint;
          label: string;
        }>({
          action: "reverse",
          lat: String(currentPoint.lat),
          lng: String(currentPoint.lng),
        });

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
          throw new Error("A readable address could not be resolved.");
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

    function acceptPosition(
      position: Location.LocationObject,
      forceAddress = false,
    ) {
      if (!active) return;

      const currentPoint = {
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

      if (refreshingRef.current) return;

      void resolveAddress(currentPoint, forceAddress).catch((cause) => {
        if (active && !latestSnapshotRef.current) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not resolve your current address.",
          );
        }
      });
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
        // Continue to live GPS.
      }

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
        // A fresh GPS fix is still attempted below.
      }

      try {
        const fresh = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        });

        if (active) {
          acceptPosition(fresh, !hasCachedPosition);
        }
      } catch (cause) {
        if (active && !latestPointRef.current) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not determine your current position.",
          );
        }
      }
    }

    void startTracking().catch((cause) => {
      if (active) {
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
      sequenceRef.current += 1;
      removeWatch?.();
    };
  }, [enabled, resolveAddress]);

  const refresh = useCallback(async (): Promise<LiveLocationSnapshot> => {
    const permission =
      await Location.getForegroundPermissionsAsync();

    if (!permission.granted) {
      throw new Error(
        "SaMi cannot access your current location. Check location permission in device settings.",
      );
    }

    refreshingRef.current = true;

    try {
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });

      const currentPoint = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };

      latestPointRef.current = currentPoint;
      setPoint(currentPoint);

      const resolved = await resolveAddress(currentPoint, true);

      if (!resolved) {
        throw new Error(
          "SaMi could not verify your latest address. Please try again.",
        );
      }

      return resolved;
    } finally {
      refreshingRef.current = false;
    }
  }, [resolveAddress]);

  return {
    point,
    snapshot,
    error,
    refresh,
  };
}
