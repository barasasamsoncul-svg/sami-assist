import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
if (!existsSync(resolve(root, "package.json"))) {
  throw new Error("Run this script from the SaMi repository root (package.json was not found).");
}

const relativePath = "tests/pesapal-ipn-verification.test.mjs";
const file = resolve(root, relativePath);
if (!existsSync(file)) throw new Error(`File not found: ${relativePath}. No files were changed.`);

const original = readFileSync(file, "utf8");
const newline = original.includes("\r\n") ? "\r\n" : original.includes("\r") ? "\r" : "\n";
let text = original.replace(/\r\n?/g, "\n");
const oldLine = "  assert.match(route, /getPesapalTransactionStatus(credentials, notification.orderTrackingId)/);";
const newLine = '  assert.ok(route.includes("getPesapalTransactionStatus(credentials, notification.orderTrackingId)"));';
const count = text.split(oldLine).length - 1;
if (count !== 1) {
  throw new Error(`Pesapal transaction-status assertion: expected exactly one occurrence, found ${count}. No files were changed.`);
}
text = text.replace(oldLine, newLine);
writeFileSync(file, text.replace(/\n/g, newline), "utf8");
console.log("SaMi Pesapal IPN test assertion corrected (1 test file). No application code or migrations changed. No Git commands were run.");
