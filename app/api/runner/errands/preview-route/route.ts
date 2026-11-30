import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { errorResponse } from "@/apps/runner/server/http";
import { getRoadRoute } from "@/lib/location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readCoordinate(
  params: URLSearchParams,
  name: string,
  minimum: number,
  maximum: number,
): number | null {
  const raw = params.get(name);

  if (raw === null || raw.trim() === "") {
    return null;
  }

  const value = Number(raw);

  if (
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    return null;
  }

  return value;
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const params = new URL(request.url).searchParams;

    const fromLatitude = readCoordinate(
      params,
      "fromLat",
      -90,
      90,
    );

    const fromLongitude = readCoordinate(
      params,
      "fromLng",
      -180,
      180,
    );

    const toLatitude = readCoordinate(
      params,
      "toLat",
      -90,
      90,
    );

    const toLongitude = readCoordinate(
      params,
      "toLng",
      -180,
      180,
    );

    if (
      fromLatitude === null ||
      fromLongitude === null ||
      toLatitude === null ||
      toLongitude === null
    ) {
      return errorResponse(
        "Valid Runner and pickup coordinates are required.",
        400,
      );
    }

    const route = await getRoadRoute(
      {
        lat: fromLatitude,
        lng: fromLongitude,
      },
      {
        lat: toLatitude,
        lng: toLongitude,
      },
    );

    return NextResponse.json(
      { route },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Incoming pickup route failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "The pickup route could not be calculated.",
      502,
    );
  }
}