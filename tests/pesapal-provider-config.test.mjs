import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const route = read("../app/api/admin/payments/providers/pesapal/route.ts");
const provider = read("../lib/payments/providers/pesapal.ts");
const crypto = read("../lib/payments/providers/secret-crypto.ts");
const migration = read("../database/migrations/2027-01-02-sami-pesapal-payment-provider-foundation.sql");
const page = read("../apps/admin/features/payments/PaymentProvidersPage.tsx");
const adminPage = read("../app/admin/payments/page.tsx");

test("Pesapal configuration stores independent Sandbox and Production records with guarded activation", () => {
  assert.match(migration, /PRIMARY KEY\s*\(provider, environment\)/);
  assert.match(migration, /environment IN \('sandbox', 'production'\)/);
  assert.match(migration, /CHECK\s*\(\s*enabled = false\s+OR\s*\(/);
  assert.match(migration, /credentials_tested_at IS NOT NULL/);
  assert.match(migration, /ipn_registered_at IS NOT NULL/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.payment_provider_config_audit/);
  assert.match(migration, /'credentials_saved'[\s\S]*'connection_tested'[\s\S]*'ipn_registered'[\s\S]*'provider_enabled'[\s\S]*'provider_disabled'/);
  assert.doesNotMatch(migration, /consumer_key\s+text\s*,/i);
  assert.doesNotMatch(migration, /consumer_secret\s+text\s*,/i);
});

test("provider credentials use authenticated AES-256-GCM encryption with environment-bound context", () => {
  assert.match(crypto, /aes-256-gcm/);
  assert.match(crypto, /randomBytes\(IV_LENGTH\)/);
  assert.match(crypto, /cipher\.setAAD\(additionalAuthenticatedData\(context, version\)\)/);
  assert.match(crypto, /decipher\.setAAD\(additionalAuthenticatedData\(context, normalizedVersion\)\)/);
  assert.match(crypto, /decipher\.setAuthTag\(authTag\)/);
  assert.match(crypto, /key\.length !== 32/);
  assert.match(crypto, /return \[[\s\S]*version[\s\S]*iv\.toString\("base64url"\)[\s\S]*authTag\.toString\("base64url"\)[\s\S]*ciphertext\.toString\("base64url"\)[\s\S]*\]\.join\("\."\)/);
});

test("Admin API requires an authenticated Admin and same-origin validation for mutations", () => {
  assert.match(route, /async function loadAdmin\(request: Request\)/);
  assert.match(route, /if \(!isSameOrigin\(request\)\)/);
  assert.match(route, /const auth = await authenticateAdmin\(request\)/);
  assert.match(route, /export async function GET\(request: Request\)[\s\S]*?authenticateAdmin\(request\)/);
  assert.match(route, /export async function PUT\(request: Request\)[\s\S]*?loadAdmin\(request\)/);
  assert.match(route, /export async function POST\(request: Request\)[\s\S]*?loadAdmin\(request\)/);
  assert.match(route, /Cache-Control.*no-store, private/);
  assert.match(adminPage, /authenticateAdmin\(\)/);
  assert.match(adminPage, /redirect\("\/admin\/login"\)/);
});

test("Admin API exposes saved-state booleans rather than stored credential ciphertext", () => {
  const publicView = route.slice(
    route.indexOf("function publicConfig("),
    route.indexOf("async function persistConnectionTest("),
  );
  assert.match(publicView, /consumerKeySaved: Boolean\(row\?\.consumer_key_ciphertext\)/);
  assert.match(publicView, /consumerSecretSaved: Boolean\(row\?\.consumer_secret_ciphertext\)/);
  assert.doesNotMatch(publicView, /consumer_key_ciphertext\s*:/);
  assert.doesNotMatch(publicView, /consumer_secret_ciphertext\s*:/);
  assert.match(page, /type="password"/);
  assert.match(page, /setDrafts\(\(current\) => \(\{ \.\.\.current, \[environment\]: \{ consumerKey: "", consumerSecret: "" \} \}\)\)/);
});

test("credential replacement increments config_version atomically and invalidates the previous test and IPN", () => {
  assert.match(route, /ON CONFLICT \(provider, environment\) DO UPDATE/);
  assert.match(route, /config_version=public\.payment_provider_configs\.config_version \+ 1/);
  assert.match(route, /RETURNING config_version/);
  assert.match(route, /SET enabled=false/);
  assert.match(route, /ipn_id=NULL/);
  assert.match(route, /ipn_url=NULL/);
  assert.match(route, /credentials_tested_at=NULL/);
  assert.match(route, /ipn_registered_at=NULL/);
  assert.match(route, /last_test_status='not_tested'/);
  assert.match(route, /await client\.query\("BEGIN"\)/);
  assert.match(route, /'credentials_saved'/);
  assert.match(route, /await client\.query\("COMMIT"\)/);
});

test("explicit connection tests always request a fresh Pesapal authentication token", () => {
  assert.match(provider, /async function getAccessToken\([\s\S]*?forceRefresh = false/);
  assert.match(provider, /if \(!forceRefresh && cached && cached\.expiresAt/);
  assert.match(provider, /getAccessToken\(credentials, true\)/);
  assert.match(route, /testPesapalCredentials\(credentials\)/);
});

test("connection-test results are version-bound and audit persistence is transactional", () => {
  assert.match(route, /WHERE provider = 'pesapal'[\s\S]*?AND environment = \$1[\s\S]*?AND config_version = \$2/);
  assert.match(route, /if \(!update\.rowCount\)[\s\S]*?ROLLBACK/);
  assert.match(route, /'connection_tested'/);
  assert.match(route, /await client\.query\("COMMIT"\)/);
  assert.match(route, /credentials changed while the connection test was running/);
});

test("configuration lookup failures are not misreported as missing credentials", () => {
  assert.match(route, /let row: ProviderConfigRow \| undefined/);
  assert.match(route, /row = await readConfig\(environment\)/);
  assert.match(route, /Pesapal configuration could not be read[\s\S]*?503/);
  assert.match(route, /if \(!row\) return response\([\s\S]*?409/);
});

test("provider activation requires tested credentials and registered IPN metadata", () => {
  assert.match(route, /row\.credentials_tested_at/);
  assert.match(route, /row\.last_test_status === "succeeded"/);
  assert.match(route, /row\.ipn_id && row\.ipn_url && row\.ipn_registered_at/);
  assert.match(route, /config_version\s*=\s*(?:config_version|public\.payment_provider_configs\.config_version)\s*\+\s*1/);
  assert.match(route, /action === "enable" \? "provider_enabled" : "provider_disabled"/);
  assert.match(page, /Provider activation remains locked until the full checkout and settlement release is complete/);
});
