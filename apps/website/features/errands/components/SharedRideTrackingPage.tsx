"use client";

import { useEffect, useMemo, useState } from "react";
import ErrandMap from "@/apps/website/features/errands/components/ErrandMap";

type SharedDestination = {
  latitude: number;
  longitude: number;
  label: string;
};
type SharedRideResponse = {
  destinations: SharedDestination[];
  runnerTransportType: "bicycle" | "motorbike" | "vehicle" | null;
  runnerLocation: {
    latitude: number;
    longitude: number;
    headingDegrees: number | null;
    speedMetersPerSecond: number | null;
    capturedAt: string;
    ageSeconds: number;
    isFinal: boolean;
  } | null;
  expiresAt: string | null;
  serverTime: string;
};

type Platform = "android" | "ios" | "other";

const ANDROID_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.sami.errands";
const IOS_STORE_URL =
  process.env.NEXT_PUBLIC_SAMI_IOS_APP_STORE_URL?.trim() ||
  "https://apps.apple.com/search?term=SaMi%20Errands";

export default function SharedRideTrackingPage({ token }: { token: string }) {
  const [data, setData] = useState<SharedRideResponse | null>(null);
  const [platform, setPlatform] = useState<Platform>("other");
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [refreshError, setRefreshError] = useState(false);

  useEffect(() => {
    const userAgent = navigator.userAgent || "";
    const isIOS =
      /iPad|iPhone|iPod/i.test(userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(userAgent);
    setPlatform(isIOS ? "ios" : isAndroid ? "android" : "other");
  }, []);

  useEffect(() => {
    let active = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;

    const refresh = async () => {
      if (!active || stopped || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(
          `/api/public/shared-rides/${encodeURIComponent(token)}`,
          { cache: "no-store", headers: { Accept: "application/json" } },
        );
        if (response.status === 404) {
          stopped = true;
          if (active) {
            setUnavailable(true);
            setData(null);
            setLoading(false);
          }
          return;
        }
        if (!response.ok) throw new Error("Live tracking is temporarily unavailable.");
        const next = (await response.json()) as SharedRideResponse;
        if (!Array.isArray(next.destinations) || next.destinations.length === 0) {
          throw new Error("The ride destination is unavailable.");
        }
        if (active) {
          setData((previous) => {
            const sameDestinations =
              previous &&
              JSON.stringify(previous.destinations) === JSON.stringify(next.destinations);
            return {
              ...next,
              destinations: sameDestinations ? previous.destinations : next.destinations,
            };
          });
          setUnavailable(false);
          setRefreshError(false);
          setLoading(false);
        }
      } catch {
        if (active) {
          setRefreshError(true);
          setLoading(false);
        }
      } finally {
        inFlight = false;
        if (active && !stopped) timer = setTimeout(refresh, 5000);
      }
    };

    void refresh();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [token]);

  const finalDestination = useMemo(() => {
    if (!data?.destinations.length) return null;
    const last = data.destinations[data.destinations.length - 1];
    return { lat: last.latitude, lng: last.longitude };
  }, [data?.destinations]);

  const additionalDestinations = useMemo(() => {
    if (!data?.destinations.length) return [];
    return data.destinations.slice(0, -1).map((destination) => ({
      lat: destination.latitude,
      lng: destination.longitude,
      label: destination.label,
    }));
  }, [data?.destinations]);

  const runnerMarkerGlyph =
    data?.runnerTransportType === "bicycle"
      ? "🚲"
      : data?.runnerTransportType === "motorbike"
        ? "🏍️"
        : data?.runnerTransportType === "vehicle"
          ? "🚗"
          : "↗";

  const storeLinks =
    platform === "android"
      ? [{ label: "Get SaMi on Google Play", href: ANDROID_STORE_URL }]
      : platform === "ios"
        ? [{ label: "Get SaMi on the App Store", href: IOS_STORE_URL }]
        : [
            { label: "Get SaMi on Google Play", href: ANDROID_STORE_URL },
            { label: "Get SaMi on the App Store", href: IOS_STORE_URL },
          ];

  const pageStyle: React.CSSProperties = {
    minHeight: "100vh",
    background: "#f4f6fb",
    color: "#111a32",
    padding: "28px 16px 48px",
    fontFamily: "Arial, Helvetica, sans-serif",
  };
  const cardStyle: React.CSSProperties = {
    background: "#ffffff",
    border: "1px solid #e4e8f0",
    borderRadius: 18,
    padding: 20,
    boxShadow: "0 8px 24px rgba(0, 5, 53, 0.06)",
  };

  return (
    <main style={pageStyle}>
      <div style={{ maxWidth: 900, margin: "0 auto", display: "grid", gap: 18 }}>
        <header style={{ ...cardStyle, background: "#000535", color: "#ffffff" }}>
          <div style={{ fontSize: 12, letterSpacing: 1.5, fontWeight: 700, opacity: 0.78 }}>
            SaMi LIVE RIDE
          </div>
          <h1 style={{ fontSize: 25, margin: "8px 0 5px" }}>Live delivery tracking</h1>
          <p style={{ margin: 0, color: "#d9e1ff", lineHeight: 1.5 }}>
            Follow the Runner’s latest location and see the delivery destinations.
          </p>
        </header>

        {loading && !data && !unavailable ? (
          <section style={cardStyle} aria-live="polite">
            Loading the shared live map…
          </section>
        ) : null}

        {unavailable ? (
          <section style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>This live link has ended</h2>
            <p style={{ color: "#5e6678", lineHeight: 1.6 }}>
              The link may have expired or the ride may have finished.
            </p>
          </section>
        ) : null}

        {data && !unavailable ? (
          <>
            <section style={cardStyle}>
              <h2 style={{ fontSize: 18, margin: "0 0 12px" }}>Live map</h2>
              <ErrandMap
                mode="track"
                pickup={null}
                destination={finalDestination}
                provider={data.runnerLocation
                  ? { lat: data.runnerLocation.latitude, lng: data.runnerLocation.longitude }
                  : null}
                additionalDestinations={additionalDestinations}
                liveMarkerLabel="Runner"
                liveMarkerGlyph={runnerMarkerGlyph}
                trackingDescription="Live Runner position and the delivery destinations only. Pickup and personal errand details are not shared."
                locationVisibilityNote="This private link shows only the Runner’s live position and delivery destinations."
                showTrackingCoordinates={false}
              />
              <p style={{ color: "#596276", fontSize: 13, margin: "12px 0 0" }}>
                {data.runnerLocation?.isFinal
                  ? "The Runner’s final submitted location is shown here until the Customer confirms or disputes completion."
                  : data.runnerLocation
                    ? "Runner location is updating automatically."
                    : "Waiting for the Runner’s next fresh GPS update."}
                {refreshError ? " The latest refresh could not connect; the map will retry." : ""}
              </p>
            </section>

            <section style={cardStyle}>
              <h2 style={{ fontSize: 18, margin: "0 0 12px" }}>Delivery destinations</h2>
              <ol style={{ margin: 0, paddingLeft: 22, display: "grid", gap: 10 }}>
                {data.destinations.map((destination, index) => (
                  <li key={`${index}-${destination.latitude}-${destination.longitude}`} style={{ lineHeight: 1.45 }}>
                    {destination.label}
                  </li>
                ))}
              </ol>
            </section>
          </>
        ) : null}

        <section style={cardStyle}>
          <h2 style={{ fontSize: 18, margin: "0 0 8px" }}>Get SaMi</h2>
          <p style={{ color: "#596276", lineHeight: 1.5, marginTop: 0 }}>
            Use SaMi to request and follow deliveries directly from the app.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {storeLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: 44,
                  padding: "0 16px",
                  borderRadius: 10,
                  background: "#000535",
                  color: "#ffffff",
                  fontWeight: 700,
                  textDecoration: "none",
                }}
              >
                {link.label}
              </a>
            ))}
          </div>
        </section>

        <footer style={{ color: "#6b7280", fontSize: 12, lineHeight: 1.5, textAlign: "center" }}>
          Shared securely by SaMi. This page does not provide access to messages, payments, account details or pickup information.
        </footer>
      </div>
    </main>
  );
}
