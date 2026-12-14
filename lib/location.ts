import "server-only";

export type Coordinates = { lat: number; lng: number };
export type RoadRoute = {
  distanceMeters: number;
  distanceKm: number;
  durationSeconds: number;
  coordinates: [number, number][];
  provider: "google-routes" | "osrm";
};

function validPoint(point: Coordinates) {
  return Number.isFinite(point.lat) && point.lat >= -90 && point.lat <= 90 &&
    Number.isFinite(point.lng) && point.lng >= -180 && point.lng <= 180;
}

function decodePolyline(encoded: string): [number, number][] {
  const coordinates: [number, number][] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let result = 0, shift = 0, byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index <= encoded.length);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    result = 0; shift = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index <= encoded.length);
    lng += (result & 1) ? ~(result >> 1) : (result >> 1);
    coordinates.push([lat / 1e5, lng / 1e5]);
  }
  return coordinates;
}

function durationSeconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value.replace(/s$/, ""));
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

export async function getRoadRoute(from: Coordinates, to: Coordinates): Promise<RoadRoute> {
  if (!validPoint(from) || !validPoint(to)) throw new Error("Both route coordinates must be valid latitude/longitude values.");

  const googleKey = process.env.GOOGLE_ROUTES_API_KEY || process.env.GOOGLE_MAPS_API_KEY || "";
  if (googleKey) {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": googleKey,
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_UNAWARE",
        polylineQuality: "OVERVIEW",
        polylineEncoding: "ENCODED_POLYLINE",
      }),
    });
    const body = await response.json().catch(() => ({}));
    const route = body?.routes?.[0];
    if (!response.ok || !route?.distanceMeters || !route?.polyline?.encodedPolyline) {
      throw new Error(body?.error?.message || "Google Routes could not calculate a driving route.");
    }
    const distanceMeters = Number(route.distanceMeters);
    const coordinates = decodePolyline(String(route.polyline.encodedPolyline));
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || coordinates.length < 2) {
      throw new Error("The route provider returned an invalid route.");
    }
    return { distanceMeters, distanceKm: distanceMeters / 1000, durationSeconds: durationSeconds(route.duration), coordinates, provider: "google-routes" };
  }

  const base = (process.env.MAP_ROUTING_BASE_URL || "https://router.project-osrm.org").replace(/\/+$/, "");
  const url = new URL(base + "/route/v1/driving/" + from.lng + "," + from.lat + ";" + to.lng + "," + to.lat);
  url.searchParams.set("overview", "full");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("steps", "false");
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(12000) });
  const body = await response.json().catch(() => ({}));
  const route = body?.routes?.[0];
  if (!response.ok || body?.code !== "Ok" || !route?.geometry?.coordinates?.length) {
    throw new Error(body?.message || "Road routing is temporarily unavailable.");
  }
  const distanceMeters = Number(route.distance);
  const coordinates = (route.geometry.coordinates as [number, number][]).map(([lng, lat]) => [lat, lng] as [number, number]);
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || coordinates.length < 2) {
    throw new Error("The route provider returned an invalid route.");
  }
  return { distanceMeters, distanceKm: distanceMeters / 1000, durationSeconds: durationSeconds(route.duration), coordinates, provider: "osrm" };
}

export async function geocodeAddress(address: string): Promise<{ point: Coordinates; label: string; provider: "google-geocoding" | "nominatim" }> {
  const query = address.trim().slice(0, 250);
  if (query.length < 3) throw new Error("Enter at least three characters for the location search.");

  const googleKey = process.env.GOOGLE_GEOCODING_API_KEY || process.env.GOOGLE_MAPS_API_KEY || "";
  if (googleKey) {
    const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
    url.searchParams.set("address", query);
    url.searchParams.set("key", googleKey);
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
    const body = await response.json().catch(() => ({}));
    const result = body?.results?.[0];
    if (!response.ok || body?.status !== "OK" || !result?.geometry?.location) {
      throw new Error(result?.formatted_address || body?.error_message || "Google Maps could not find this address.");
    }
    return {
      point: { lat: Number(result.geometry.location.lat), lng: Number(result.geometry.location.lng) },
      label: String(result.formatted_address || query).slice(0, 300),
      provider: "google-geocoding",
    };
  }

  // Nominatim is used only for a user-triggered search (never autocomplete).
  // Keep requests low-volume; configure a commercial/self-hosted endpoint for production scale.
  const base = (process.env.MAP_GEOCODING_BASE_URL || "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
  const url = new URL(base + "/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  url.searchParams.set("q", query);
  const headers: Record<string, string> = { "Accept-Language": "en", "User-Agent": "SaMi/1.0" };
  if (process.env.MAP_CONTACT_EMAIL) headers["From"] = process.env.MAP_CONTACT_EMAIL;
  const response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(10000) });
  const body = await response.json().catch(() => []);
  const result = Array.isArray(body) ? body[0] : null;
  if (!response.ok || !result) throw new Error("No matching location was found. Choose it directly on the map or check the address.");
  const point = { lat: Number(result.lat), lng: Number(result.lon) };
  if (!validPoint(point)) throw new Error("The geocoding service returned an invalid location.");
  return { point, label: String(result.display_name || query).slice(0, 300), provider: "nominatim" };
}

function distanceBetweenCoordinatesMeters(
  a: Coordinates,
  b: Coordinates,
): number {
  const radians = (value: number) => (value * Math.PI) / 180;

  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) *
      Math.cos(radians(b.lat)) *
      Math.sin(dLng / 2) ** 2;

  return (
    6371000 *
    2 *
    Math.atan2(
      Math.sqrt(h),
      Math.sqrt(1 - h),
    )
  );
}

async function resolveDestinationLabel(
  point: Coordinates,
  apiKey: string,
): Promise<string | null> {
  try {
    const response = await fetch(
      "https://geocode.googleapis.com/v4/geocode/destinations",
      {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": [
            "destinations.primary.displayName",
            "destinations.primary.formattedAddress",
            "destinations.primary.structureType",
            "destinations.containingPlaces.displayName",
            "destinations.containingPlaces.formattedAddress",
            "destinations.containingPlaces.structureType",
            "destinations.landmarks.place.displayName",
            "destinations.landmarks.relationalDescription",
          ].join(","),
        },
        body: JSON.stringify({
          languageCode: "en",
          regionCode: "KE",
          travelModes: ["DRIVE"],
          locationQuery: {
            location: {
              latitude: point.lat,
              longitude: point.lng,
            },
            placeFilter: {
              addressability: "ANY",
            },
          },
        }),
      },
    );

    if (!response.ok) return null;

    const body = await response.json().catch(() => ({}));
    const destination = body?.destinations?.[0];

    if (!destination) return null;

    const primary = destination.primary;

    const containingPlaces = Array.isArray(
      destination.containingPlaces,
    )
      ? destination.containingPlaces
      : [];

    // When a coordinate is inside a larger campus or property,
    // prefer the named grounds over an internal sub-location.
    const grounds = containingPlaces.find(
      (place: any) =>
        place.structureType === "GROUNDS" &&
        place.displayName?.text?.trim(),
    );

    const namedContainer = containingPlaces.find(
      (place: any) =>
        place.displayName?.text?.trim(),
    );

    const selected =
      (primary?.structureType === "GROUNDS" ? primary : null) ||
      grounds ||
      primary ||
      namedContainer;

    const name = selected?.displayName?.text?.trim();
    const address = selected?.formattedAddress?.trim();

    if (name) {
      if (
        address &&
        !address.toLowerCase().includes(name.toLowerCase())
      ) {
        return `${name}, ${address}`;
      }

      return address || name;
    }

    // A nearby named landmark is a useful fallback when
    // Google cannot identify a primary destination.
    const landmark = destination.landmarks?.find(
      (item: any) => item.place?.displayName?.text?.trim(),
    );

    const landmarkName =
      landmark?.place?.displayName?.text?.trim();

    if (landmarkName) {
      return `Near ${landmarkName}`;
    }

    return null;
  } catch {
    // Preserve the existing reverse-geocoding fallback.
    return null;
  }
}
export async function reverseGeocodeCoordinates(
  point: Coordinates,
): Promise<{
  point: Coordinates;
  label: string;
  provider: "google-geocoding";
}> {
  if (!validPoint(point)) {
    throw new Error("Invalid coordinates for reverse geocoding.");
  }

  const googleKey =
    process.env.GOOGLE_GEOCODING_API_KEY?.trim() ||
    process.env.GOOGLE_MAPS_API_KEY?.trim() ||
    process.env.GOOGLE_PLACES_API_KEY?.trim() ||
    "";

  if (!googleKey) {
    throw new Error("GOOGLE_GEOCODING_API_KEY is not configured.");
  }

  const url = new URL(
    "https://maps.googleapis.com/maps/api/geocode/json",
  );

  url.searchParams.set("latlng", `${point.lat},${point.lng}`);
  url.searchParams.set("key", googleKey);
  url.searchParams.set("language", "en");
  url.searchParams.set("region", "ke");

  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  const body = await response.json().catch(() => ({}));

if (!response.ok || body?.status !== "OK") {
  throw new Error(
    body?.error_message ||
      "Google reverse geocoding is unavailable.",
  );
}

const results = Array.isArray(body?.results)
  ? body.results
  : [];

const candidates = results.flatMap((result: any) => {
  const address = result.formatted_address?.trim();
  const types: string[] = Array.isArray(result.types)
    ? result.types
    : [];

  const resultPoint = {
    lat: Number(result.geometry?.location?.lat),
    lng: Number(result.geometry?.location?.lng),
  };

  const isPlusCode =
    types.includes("plus_code") ||
    /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,}(?:\s|,|$)/i.test(
      address || "",
    );

  if (
    !address ||
    isPlusCode ||
    !validPoint(resultPoint)
  ) {
    return [];
  }

  return [{
    address,
    types,
    distance: distanceBetweenCoordinatesMeters(
      point,
      resultPoint,
    ),
  }];
});

const nearest = (
  typesToMatch: string[],
  maxDistance: number,
) =>
  candidates
    .filter(
      (candidate: any) =>
        candidate.distance <= maxDistance &&
        candidate.types.some((type: string) =>
          typesToMatch.includes(type),
        ),
    )
    .sort(
      (a: any, b: any) => a.distance - b.distance,
    )[0];

// Prefer an establishment or named building when
// the customer is actually very close to it.
const nearbyPlace = nearest(
  ["point_of_interest", "establishment"],
  60,
);

const nearbyAddress = nearest(
  ["street_address", "premise", "subpremise", "intersection"],
  150,
);

const nearbyRoad = nearest(
  ["route"],
  150,
);

const nearbyArea = nearest(
  [
    "neighborhood",
    "sublocality",
    "sublocality_level_1",
    "locality",
  ],
  1000,
);

const selected =
  nearbyPlace ||
  nearbyAddress ||
  nearbyRoad;

const destinationLabel = nearbyPlace
  ? null
  : await resolveDestinationLabel(point, googleKey);

const label =
  destinationLabel ||
  selected?.address ||
  (nearbyArea
    ? `Unnamed road, ${nearbyArea.address}`
    : "Unnamed road");

return {
  // CRITICAL: return the original device GPS coordinates.
  // Never use Google's result.geometry.location here.
  point,
  label: label.slice(0, 300),
  provider: "google-geocoding",
  };
}
export type LocationSuggestion = {
  id: string;
  provider: "google";
  placeId?: string;
  label: string;
  subtitle: string;
  fullAddress: string;
  point?: Coordinates;
};

type LocationSearchOptions = {
  lat?: number;
  lng?: number;
  sessionToken: string;
};

export async function searchLocationSuggestions(
  query: string,
  options: LocationSearchOptions,
): Promise<LocationSuggestion[]> {
  const input = query.trim().slice(0, 200);

  if (input.length < 3) return [];

  const googleKey =
    process.env.GOOGLE_PLACES_API_KEY?.trim() || "";

  if (!googleKey) {
    throw new Error(
      "GOOGLE_PLACES_API_KEY is not configured.",
    );
  }

  const sessionToken = options.sessionToken.trim();

  if (!/^[A-Za-z0-9_-]{1,36}$/.test(sessionToken)) {
    throw new Error("Invalid Google Places session token.");
  }

  const body: Record<string, unknown> = {
    input,
    languageCode: "en",
    regionCode: "KE",
    sessionToken,
    includeQueryPredictions: false,
  };

  if (
    options.lat !== undefined &&
    options.lng !== undefined &&
    validPoint({
      lat: options.lat,
      lng: options.lng,
    })
  ) {
    body.locationBias = {
      circle: {
        center: {
          latitude: options.lat,
          longitude: options.lng,
        },
       radius: 8000,
      },
    };
  }

  const response = await fetch(
    "https://places.googleapis.com/v1/places:autocomplete",
    {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": googleKey,
        "X-Goog-FieldMask":
          "suggestions.placePrediction.placeId," +
          "suggestions.placePrediction.text.text," +
          "suggestions.placePrediction.structuredFormat.mainText.text," +
          "suggestions.placePrediction.structuredFormat.secondaryText.text",
      },
      body: JSON.stringify(body),
    },
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      result?.error?.message ||
        "Google location search is unavailable.",
    );
  }

  const suggestions = Array.isArray(result.suggestions)
    ? result.suggestions
    : [];

  return suggestions.flatMap((item: {
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: {
        mainText?: { text?: string };
        secondaryText?: { text?: string };
      };
    };
  }) => {
    const place = item.placePrediction;

    if (!place?.placeId || !place.text?.text) {
      return [];
    }

    return [{
      id: place.placeId,
      provider: "google" as const,
      placeId: place.placeId,
      label:
        place.structuredFormat?.mainText?.text ||
        place.text.text.split(",")[0],
      subtitle:
        place.structuredFormat?.secondaryText?.text || "",
      fullAddress: place.text.text,
    }];
  });
}

export async function resolveGooglePlace(
  placeId: string,
  sessionToken: string,
): Promise<{
  point: Coordinates;
  label: string;
}> {
const googleKey =
  process.env.GOOGLE_PLACES_API_KEY?.trim() || "";

  if (!googleKey) {
    throw new Error("Google Places is not configured.");
  }

  const url = new URL(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
  );

  url.searchParams.set("sessionToken", sessionToken);
  url.searchParams.set("regionCode", "KE");

  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: {
      "X-Goog-Api-Key": googleKey,
      "X-Goog-FieldMask": "formattedAddress,location",
    },
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok || !result.location) {
    throw new Error(
      result?.error?.message ||
        "The selected location could not be resolved.",
    );
  }

  const point = {
    lat: Number(result.location.latitude),
    lng: Number(result.location.longitude),
  };

  if (!validPoint(point)) {
    throw new Error("The selected location has invalid coordinates.");
  }

  return {
    point,
    label: result.formattedAddress || "",
  };
}
