import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { mkdirSync } from "node:fs";

const repoRoot = process.cwd();
if (!existsSync(resolve(repoRoot, "package.json"))) {
  throw new Error("Run this script from the SaMi repository root (package.json was not found).");
}

const staged = new Map();

function stageReplacement(relativePath, oldValue, newValue, label) {
  const absolute = resolve(repoRoot, relativePath);
  if (!existsSync(absolute)) throw new Error(`${label}: file not found: ${relativePath}. No files were changed.`);

  const original = readFileSync(absolute, "utf8");
  const newline = original.includes("\r\n") ? "\r\n" : original.includes("\r") ? "\r" : "\n";
  let normalized = original.replace(/\r\n?/g, "\n");
  const count = normalized.split(oldValue).length - 1;
  if (count !== 1) {
    throw new Error(`${label}: expected exactly one occurrence, found ${count}. No files were changed.`);
  }
  normalized = normalized.replace(oldValue, newValue);
  staged.set(absolute, normalized.replace(/\n/g, newline));
}

// Phase 4 generated this assertion from a template string. Its `\\(` escape
// was reduced to `(`, leaving an invalid regular-expression literal.
stageReplacement(
  "tests/pesapal-ipn-verification.test.mjs",
  "assert.match(route, /verifyPesapalTransaction(/);",
  "assert.match(route, /verifyPesapalTransaction\\(/);",
  "Pesapal verifier test regular expression",
);

// Phase 4 deliberately changed the Customer completion UI from M-PESA-specific
// copy to provider-neutral online-payment wording. Keep the regressions aligned.
const oldCopyAssertion = 'screen.includes("Upfront M-PESA payment was not confirmed")';
const newCopyAssertion = 'screen.includes("Upfront online payment was not confirmed")';
stageReplacement(
  "tests/customer-completion-rating-flow.test.mjs",
  oldCopyAssertion,
  newCopyAssertion,
  "Customer completion-flow copy assertion",
);
stageReplacement(
  "tests/payment-settlement-receipts.test.mjs",
  oldCopyAssertion,
  newCopyAssertion,
  "Payment settlement completion-copy assertion",
);

// All source anchors have been validated before any file is written.
for (const [absolute, content] of staged) {
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, "utf8");
}

console.log(`SaMi Pesapal Phase 4.3 test corrections applied (${staged.size} test files). No Git commands were run.`);
