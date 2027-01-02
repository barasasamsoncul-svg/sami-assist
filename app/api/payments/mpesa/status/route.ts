import { NextResponse } from "next/server";
import { getDarajaConfig } from "@/lib/payments/mpesa/daraja-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = getDarajaConfig();

  return NextResponse.json(
    {
      provider: "mpesa",
      configured: config.configured,
      environment: config.environment ?? "unconfigured",
      transactionType: config.transactionType,
      missing: config.missing,
    },
    {
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}