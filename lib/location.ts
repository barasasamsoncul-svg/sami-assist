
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
  return (
    Number.isFinite(point.lat) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    Number.isFinite(point.lng) &&
    point.lng >= -180 &&
    point.lng <= 180
  );
}

function decodePolyline(encoded: string): [number, number][] {
  const coordinates: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte = 0;

    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index <= encoded.length);

    lat += (result & 1) ? ~(result >> 1) : (result >> 1);

    result = 0;
    shift = 0;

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
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, value);
  }

  if (typeof value === "string") {
    const parsed = Number.parseFloat(value.replace(/s$/, ""));

    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed);
    }
  }

  return 0;
}

export async function getRoadRoute(
  from: Coordinates,
  to: Coordinates,
): Promise<RoadRoute> {
  if (!validPoint(from) || !validPoint(to)) {
    throw new Error(
      "Both route coordinates must be valid latitude/longitude values.",
    );
  }

  const googleKey =
    process.env.GOOGLE_ROUTES_API_KEY ||
    process.env.GOOGLE_MAPS_API_KEY ||
    "";

  if (googleKey) {
    const response = await fetch(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": googleKey,
          "X-Goog-FieldMask":
            "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline",
        },
        body: JSON.stringify({
          origin: {
            location: {
              latLng: {
                latitude: from.lat,
                longitude: from.lng,
              },
            },
          },
          destination: {
            location: {
              latLng: {
                latitude: to.lat,
                longitude: to.lng,
              },
            },
          },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE",
          polylineQuality: "OVERVIEW",
          polylineEncoding: "ENCODED_POLYLINE",
        }),
      },
    );

    const body = await response.json().catch(() => ({}));
    const route = body?.routes?.[0];

    if (
      !response.ok ||
      !route?.distanceMeters ||
      !route?.polyline?.encodedPolyline
    ) {
      throw new Error(
        body?.error?.message ||
          "Google Routes could not calculate a driving route.",
      );
    }

    const distanceMeters = Number(route.distanceMeters);

    const coordinates = decodePolyline(
      String(route.polyline.encodedPolyline),
    );

    if (
      !Number.isFinite(distanceMeters) ||
      distanceMeters <= 0 ||
      coordinates.length < 2
    ) {
      throw new Error(
        "The route provider returned an invalid route.",
      );
    }

    return {
      distanceMeters,
      distanceKm: distanceMeters / 1000,
      durationSeconds: durationSeconds(route.duration),
      coordinates,
      provider: "google-routes",
    };
  }

  const base = (
    process.env.MAP_ROUTING_BASE_URL ||
    "https://router.project-osrm.org"
  ).replace(/\/+$/, "");

  const url = new URL(
    base +
      "/route/v1/driving/" +
      from.lng +
      "," +
      from.lat +
      ";" +
      to.lng +
      "," +
      to.lat,
  );

  url.searchParams.set("overview", "full");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("steps", "false");

  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });

  const body = await response.json().catch(() => ({}));
  const route = body?.routes?.[0];

  if (
    !response.ok ||
    body?.code !== "Ok" ||
    !route?.geometry?.coordinates?.length
  ) {
    throw new Error(
      body?.message || "Road routing is temporarily unavailable.",
    );
  }

  const distanceMeters = Number(route.distance);

  const coordinates = (
    route.geometry.coordinates as [number, number][]
  ).map(([lng, lat]) => [lat, lng] as [number, number]);

  if (
    !Number.isFinite(distanceMeters) ||
    distanceMeters <= 0 ||
    coordinates.length < 2
  ) {
    throw new Error(
      "The route provider returned an invalid route.",
    );
  }

  return {
    distanceMeters,
    distanceKm: distanceMeters / 1000,
    durationSeconds: durationSeconds(route.duration),
    coordinates,
    provider: "osrm",
  };
}

export async function geocodeAddress(
  address: string,
): Promise<{
  point: Coordinates;
  label: string;
  provider: "google-geocoding" | "nominatim";
}> {
  const query = address.trim().slice(0, 250);

  if (query.length < 3) {
    throw new Error(
      "Enter at least three characters for the location search.",
    );
  }

  const googleKey =
    process.env.GOOGLE_GEOCODING_API_KEY ||
    process.env.GOOGLE_MAPS_API_KEY ||
    "";

  if (googleKey) {
    const url = new URL(
      "https://maps.googleapis.com/maps/api/geocode/json",
    );

    url.searchParams.set("address", query);
    url.searchParams.set("key", googleKey);

    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    const body = await response.json().catch(() => ({}));
    const result = body?.results?.[0];

    if (
      !response.ok ||
      body?.status !== "OK" ||
      !result?.geometry?.location
    ) {
      throw new Error(
        result?.formatted_address ||
          body?.error_message ||
          "Google Maps could not find this address.",
      );
    }

    return {
      point: {
        lat: Number(result.geometry.location.lat),
        lng: Number(result.geometry.location.lng),
      },
      label: String(
        result.formatted_address || query,
      ).slice(0, 300),
      provider: "google-geocoding",
    };
  }

  // Nominatim is used only for a user-triggered search.
  // It is never used for autocomplete.
  // Configure a commercial or self-hosted endpoint for production scale.
  const base = (
    process.env.MAP_GEOCODING_BASE_URL ||
    "https://nominatim.openstreetmap.org"
  ).replace(/\/+$/, "");

  const url = new URL(base + "/search");

  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "1");
  url.searchParams.set("q", query);

  const headers: Record<string, string> = {
    "Accept-Language": "en",
    "User-Agent": "SaMi/1.0",
  };

  if (process.env.MAP_CONTACT_EMAIL) {
    headers["From"] = process.env.MAP_CONTACT_EMAIL;
  }

  const response = await fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  const body = await response.json().catch(() => []);
  const result = Array.isArray(body) ? body[0] : null;

  if (!response.ok || !result) {
    throw new Error(
      "No matching location was found. Choose it directly on the map or check the address.",
    );
  }

  const point = {
    lat: Number(result.lat),
    lng: Number(result.lon),
  };

  if (!validPoint(point)) {
    throw new Error(
      "The geocoding service returned an invalid location.",
    );
  }

  return {
    point,
    label: String(
      result.display_name || query,
    ).slice(0, 300),
    provider: "nominatim",
  };
}

/* =========================================================
   CURRENT LOCATION LABEL RESOLUTION
========================================================= */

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

type GeoJsonPolygon = {
  type?: string;
  coordinates?: unknown;
};

type DestinationPlaceView = {
  displayName?: {
    text?: string;
  };
  formattedAddress?: string;
  structureType?: string;
  primaryType?: string;
  types?: string[];
  location?: {
    latitude?: number;
    longitude?: number;
  };
  displayPolygon?: GeoJsonPolygon;
};

type DestinationContext = {
  placeLabel: string | null;
  landmarkLabel: string | null;
};

/**
 * Checks whether a GPS point is on or very close to a polygon edge.
 * Google polygon coordinates use [longitude, latitude].
 */
function pointOnRingEdge(
  point: Coordinates,
  first: number[],
  second: number[],
): boolean {
  const latitudeScale = 110540;

  const longitudeScale =
    111320 * Math.cos((point.lat * Math.PI) / 180);

  const ax = (first[0] - point.lng) * longitudeScale;
  const ay = (first[1] - point.lat) * latitudeScale;

  const bx = (second[0] - point.lng) * longitudeScale;
  const by = (second[1] - point.lat) * latitudeScale;

  const dx = bx - ax;
  const dy = by - ay;

  const lengthSquared = dx * dx + dy * dy;

  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            -((ax * dx + ay * dy) / lengthSquared),
          ),
        );

  const closestX = ax + t * dx;
  const closestY = ay + t * dy;

  return Math.hypot(closestX, closestY) <= 3;
}

function pointInRing(
  point: Coordinates,
  ring: unknown,
): boolean {
  if (!Array.isArray(ring) || ring.length < 3) {
    return false;
  }

  const coordinates = ring.filter(
    (entry): entry is number[] =>
      Array.isArray(entry) &&
      entry.length >= 2 &&
      Number.isFinite(Number(entry[0])) &&
      Number.isFinite(Number(entry[1])),
  );

  if (coordinates.length < 3) return false;

  let inside = false;

  for (
    let index = 0, previous = coordinates.length - 1;
    index < coordinates.length;
    previous = index++
  ) {
    const current = coordinates[index];
    const prior = coordinates[previous];

    if (pointOnRingEdge(point, prior, current)) {
      return true;
    }

    const [currentLng, currentLat] = current;
    const [priorLng, priorLat] = prior;

    const crosses =
      (currentLat > point.lat) !==
      (priorLat > point.lat);

    if (
      crosses &&
      point.lng <
        ((priorLng - currentLng) *
          (point.lat - currentLat)) /
          (priorLat - currentLat) +
          currentLng
    ) {
      inside = !inside;
    }
  }

  return inside;
}

function pointInPolygonRings(
  point: Coordinates,
  rings: unknown,
): boolean {
  if (!Array.isArray(rings) || rings.length === 0) {
    return false;
  }

  // First ring is the outer boundary.
  // Subsequent rings represent holes.
  if (!pointInRing(point, rings[0])) {
    return false;
  }

  return !rings
    .slice(1)
    .some((hole) => pointInRing(point, hole));
}

function pointInsideDisplayPolygon(
  point: Coordinates,
  polygon: GeoJsonPolygon | undefined,
): boolean {
  if (!polygon || !Array.isArray(polygon.coordinates)) {
    return false;
  }

  if (polygon.type === "Polygon") {
    return pointInPolygonRings(
      point,
      polygon.coordinates,
    );
  }

  if (polygon.type === "MultiPolygon") {
    return polygon.coordinates.some((rings) =>
      pointInPolygonRings(point, rings),
    );
  }

  return false;
}

function isBroadGeographicPlace(
  place: DestinationPlaceView,
): boolean {
  const broadTypes = new Set([
    "country",
    "political",
    "locality",
    "neighborhood",
    "sublocality",
    "sublocality_level_1",
    "sublocality_level_2",
    "sublocality_level_3",
    "administrative_area_level_1",
    "administrative_area_level_2",
    "administrative_area_level_3",
    "administrative_area_level_4",
    "administrative_area_level_5",
    "postal_code",
    "postal_town",
  ]);

  const types = [
    place.primaryType,
    ...(place.types || []),
  ].filter(
    (type): type is string =>
      typeof type === "string",
  );

  return types.some((type) => broadTypes.has(type));
}

function formatDestinationPlace(
  place: DestinationPlaceView,
): string | null {
  // Do not treat a city, locality or administrative area
  // as the customer's physical destination.
  if (isBroadGeographicPlace(place)) {
    return null;
  }

  // A real named destination must have a display name.
  // Never use formattedAddress alone as its identity.
  const name = place.displayName?.text?.trim() || "";

  if (!name) return null;

  const address = place.formattedAddress?.trim() || "";

  if (!address) return name;

  if (address.toLowerCase().includes(name.toLowerCase())) {
    return address;
  }

  return `${name}, ${address}`;
}

function structurePriority(
  structureType: string | undefined,
): number {
  switch (structureType) {
    case "GROUNDS":
      return 0;

    case "BUILDING":
      return 1;

    case "SECTION":
      return 2;

    case "POINT":
      return 3;

    default:
      return 4;
  }
}

/**
 * Identifies a named property only when the customer's GPS
 * coordinate is inside its mapped building or grounds outline.
 *
 * A nearby business is never automatically treated as the
 * customer's actual position.
 */
async function resolveDestinationContext(
  point: Coordinates,
  apiKey: string,
): Promise<DestinationContext> {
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
            "destinations.primary.primaryType",
            "destinations.primary.types",
            "destinations.primary.location",
            "destinations.primary.displayPolygon",

            "destinations.containingPlaces.displayName",
            "destinations.containingPlaces.formattedAddress",
            "destinations.containingPlaces.structureType",
            "destinations.containingPlaces.primaryType",
            "destinations.containingPlaces.types",
            "destinations.containingPlaces.location",
            "destinations.containingPlaces.displayPolygon",

            "destinations.landmarks.place.displayName",
            "destinations.landmarks.place.formattedAddress",
            "destinations.landmarks.relationalDescription",
            "destinations.landmarks.straightLineDistanceMeters",
          ].join(","),
        },
        body: JSON.stringify({
          languageCode: "en",
          regionCode: "KE",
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

    if (!response.ok) {
      return {
        placeLabel: null,
        landmarkLabel: null,
      };
    }

    const body = await response.json().catch(() => ({}));

    const destinations = Array.isArray(body?.destinations)
      ? body.destinations
      : [];

    const containingMatches: Array<{
      place: DestinationPlaceView;
      label: string;
    }> = [];

    let closestLandmark: {
      label: string;
      distance: number;
    } | null = null;

    for (const destination of destinations) {
      const primary = destination?.primary as
        | DestinationPlaceView
        | undefined;

      const containingPlaces = Array.isArray(
        destination?.containingPlaces,
      )
        ? (destination.containingPlaces as DestinationPlaceView[])
        : [];

      const views = [
        ...(primary ? [primary] : []),
        ...containingPlaces,
      ];

      // Only consider places whose mapped boundary actually
      // contains the customer's device GPS coordinate.
for (const place of views) {
  const label = formatDestinationPlace(place);

  const isPhysicalDestination = [
    "BUILDING",
    "GROUNDS",
    "SECTION",
  ].includes(place.structureType || "");

  if (
    isPhysicalDestination &&
    label &&
    pointInsideDisplayPolygon(
      point,
      place.displayPolygon,
    )
  ) {
    containingMatches.push({
      place,
      label,
    });
  }
}

      // Nearby landmarks are retained as secondary context.
      const landmarks = Array.isArray(destination?.landmarks)
        ? destination.landmarks
        : [];

      for (const landmark of landmarks) {
        const distance = Number(
          landmark?.straightLineDistanceMeters,
        );

        const placeName =
          landmark?.place?.displayName?.text?.trim();

        const relationalDescription =
          landmark?.relationalDescription?.text?.trim();

        if (
          !placeName ||
          !Number.isFinite(distance) ||
          distance > 100
        ) {
          continue;
        }

        const label =
          relationalDescription || `Near ${placeName}`;

        if (
          !closestLandmark ||
          distance < closestLandmark.distance
        ) {
          closestLandmark = {
            label,
            distance,
          };
        }
      }
    }

    // If a coordinate is inside both a building and its campus,
    // prefer the containing grounds as the broader pickup identity.
    containingMatches.sort(
      (a, b) =>
        structurePriority(a.place.structureType) -
        structurePriority(b.place.structureType),
    );

    return {
      placeLabel: containingMatches[0]?.label || null,
      landmarkLabel: closestLandmark?.label || null,
    };
  } catch {
    // Destination lookup is an enhancement.
    // Standard reverse geocoding remains available if it fails.
    return {
      placeLabel: null,
      landmarkLabel: null,
    };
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
    throw new Error(
      "GOOGLE_GEOCODING_API_KEY is not configured.",
    );
  }

  const url = new URL(
    "https://maps.googleapis.com/maps/api/geocode/json",
  );

  url.searchParams.set(
    "latlng",
    `${point.lat},${point.lng}`,
  );

  url.searchParams.set("key", googleKey);
  url.searchParams.set("language", "en");
  url.searchParams.set("region", "ke");

  // Run both Google lookups concurrently.
  // Search Destinations identifies mapped properties.
  // Reverse geocoding supplies the road/address fallback.
  const [response, destinationContext] = await Promise.all([
    fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }),
    resolveDestinationContext(point, googleKey),
  ]);

  const body = await response.json().catch(() => ({}));

  if (
    !response.ok ||
    !["OK", "ZERO_RESULTS"].includes(body?.status)
  ) {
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

  const isPlusCode =
    types.includes("plus_code") ||
    /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,}(?:\s|,|$)/i.test(
      address || "",
    );

  if (!address || isPlusCode) {
    return [];
  }

  return [{
    address,
    types,
  }];
});

// Keep Google's original relevance ordering.
// Do not calculate distance from the result's representative
// geometry point; it is not necessarily the customer's GPS point.
const streetLevelResult = candidates.find(
  (candidate: any) =>
    candidate.types.some((type: string) =>
      [
        "street_address",
        "intersection",
        "route",
        "premise",
        "subpremise",
      ].includes(type),
    ),
);

// Only use a neighbourhood or sublocality as context.
// Never use Nairobi, a county, or another broad locality
// as the customer's main pickup address.
const nearbyArea = candidates.find(
  (candidate: any) =>
    candidate.types.some((type: string) =>
      [
        "neighborhood",
        "sublocality",
        "sublocality_level_1",
        "sublocality_level_2",
      ].includes(type),
    ),
);

let label =
  destinationContext.placeLabel ||
  streetLevelResult?.address ||
  "Unnamed road";

if (
  !destinationContext.placeLabel &&
  destinationContext.landmarkLabel
) {
  const landmarkName =
    destinationContext.landmarkLabel.replace(
      /^near\s+/i,
      "",
    );

  if (
    !label.toLowerCase().includes(
      landmarkName.toLowerCase(),
    )
  ) {
    label = `${label}, ${destinationContext.landmarkLabel}`;
  }
}


  // A nearby business is secondary context only.
  // It cannot replace the road label unless the GPS point
  // is actually inside that business's mapped outline.
  if (
    !destinationContext.placeLabel &&
    destinationContext.landmarkLabel
  ) {
    const landmarkName =
      destinationContext.landmarkLabel.replace(
        /^near\s+/i,
        "",
      );

    if (
      !label
        .toLowerCase()
        .includes(landmarkName.toLowerCase())
    ) {
      label =
        `${label}, ${destinationContext.landmarkLabel}`;
    }
  }

  return {
    // The customer's original device GPS coordinate is authoritative.
    // Never substitute a POI centre, building centre, entrance,
    // road geometry point or Google navigation point here.
    point,
    label: label.slice(0, 300),
    provider: "google-geocoding",
  };
}

/* =========================================================
   GOOGLE PLACES AUTOCOMPLETE
========================================================= */

export type LocationSuggestion = {
  id: string;
  provider: "google";
  placeId?: string;
  label: string;
  subtitle: string;
  fullAddress: string;
  point?: Coordinates;
  types?: string[];
  labelMatches?: {
    startOffset: number;
    endOffset: number;
  }[];
  subtitleMatches?: {
    startOffset: number;
    endOffset: number;
  }[];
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

 if (input.length < 2) return [];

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
  "suggestions.placePrediction.types," +
  "suggestions.placePrediction.text.text," +
  "suggestions.placePrediction.structuredFormat.mainText.text," +
  "suggestions.placePrediction.structuredFormat.mainText.matches," +
  "suggestions.placePrediction.structuredFormat.secondaryText.text," +
  "suggestions.placePrediction.structuredFormat.secondaryText.matches",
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
  types?: string[];
  text?: {
    text?: string;
  };
  structuredFormat?: {
    mainText?: {
      text?: string;
      matches?: Array<{
        startOffset?: number;
        endOffset?: number;
      }>;
    };
    secondaryText?: {
      text?: string;
      matches?: Array<{
        startOffset?: number;
        endOffset?: number;
      }>;
    };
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
      types: Array.isArray(place.types) ? place.types : [],

labelMatches: (place.structuredFormat?.mainText?.matches ?? [])
  .flatMap((match) => {
    const startOffset = match.startOffset;
    const endOffset = match.endOffset;

    if (
      !Number.isInteger(startOffset) ||
      !Number.isInteger(endOffset) ||
      startOffset! < 0 ||
      endOffset! <= startOffset!
    ) {
      return [];
    }

    return [{ startOffset: startOffset!, endOffset: endOffset! }];
  }),

subtitleMatches: (place.structuredFormat?.secondaryText?.matches ?? [])
  .flatMap((match) => {
    const startOffset = match.startOffset;
    const endOffset = match.endOffset;

    if (
      !Number.isInteger(startOffset) ||
      !Number.isInteger(endOffset) ||
      startOffset! < 0 ||
      endOffset! <= startOffset!
    ) {
      return [];
    }

    return [{ startOffset: startOffset!, endOffset: endOffset! }];
  }),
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
    throw new Error(
      "The selected location has invalid coordinates.",
    );
  }

  return {
    point,
    label: result.formattedAddress || "",
  };
}
