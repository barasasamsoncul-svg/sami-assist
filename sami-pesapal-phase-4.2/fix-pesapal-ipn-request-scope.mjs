import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const target = "app/api/payments/pesapal/ipn/route.ts";
const absolute = resolve(process.cwd(), target);
const original = readFileSync(absolute, "utf8");
const newline = original.includes("\r\n") ? "\r\n" : original.includes("\r") ? "\r" : "\n";
let source = original.replace(/\r\n?/g, "\n");

function replaceExactly(oldValue, newValue, label) {
  const count = source.split(oldValue).length - 1;
  if (count !== 1) {
    throw new Error(`${label}: expected exactly one match, found ${count}. No changes were written.`);
  }
  source = source.replace(oldValue, newValue);
}

// processNotification is a helper, not a route handler. The Phase 4 dispatch
// wake block needs the incoming request origin, so pass it explicitly from GET
// and POST instead of referencing an out-of-scope `request` variable.
replaceExactly(
  "async function processNotification(notification: Notification) {",
  "async function processNotification(notification: Notification, requestOrigin: string) {",
  "IPN processNotification signature",
);
replaceExactly(
  "const baseUrl = process.env.APP_URL?.trim() || new URL(request.url).origin;",
  "const baseUrl = process.env.APP_URL?.trim() || requestOrigin;",
  "IPN dispatch base URL",
);
replaceExactly(
  "return processNotification(parseGetNotification(request));",
  "return processNotification(parseGetNotification(request), new URL(request.url).origin);",
  "IPN GET request origin forwarding",
);
replaceExactly(
  "return processNotification(notification);",
  "return processNotification(notification, new URL(request.url).origin);",
  "IPN POST request origin forwarding",
);

if (source.includes("new URL(request.url).origin;") || !source.includes("processNotification(notification: Notification, requestOrigin: string)")) {
  throw new Error("IPN request-scope validation failed. No changes were written.");
}

writeFileSync(absolute, source.replace(/\n/g, newline), "utf8");
console.log("SaMi Pesapal IPN request-scope fix applied (1 file). No Git commands were run.");
