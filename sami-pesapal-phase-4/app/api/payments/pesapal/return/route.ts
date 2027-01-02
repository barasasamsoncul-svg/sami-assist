import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const errandId = url.searchParams.get("errandId") || "";
  if (!UUID.test(errandId)) {
    return new NextResponse("Invalid SaMi errand reference.", {
      status: 400,
      headers: { "Cache-Control": "no-store, private", "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  // Expo's configured scheme is `sami`; group segments are omitted in the
  // public deep-link path. The app's tracking screen polls SaMi's payment API.
  const appUrl = `sami://errand/${errandId}/tracking`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Return to SaMi</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:12vh auto;padding:1.5rem;color:#101828"><h2>Return to SaMi</h2><p>Pesapal has returned you to SaMi. Your payment is not complete until SaMi verifies it.</p><p><a href="${appUrl}" style="display:inline-block;padding:14px 20px;background:#000535;color:#fff;border-radius:999px;text-decoration:none;font-weight:700">Return to SaMi</a></p><script>window.location.replace(${JSON.stringify(appUrl)});</script></body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Cache-Control": "no-store, private",
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
