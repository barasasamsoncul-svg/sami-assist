import { NextResponse } from "next/server";
import { isIP } from "node:net";

import { authenticateAdmin, isSameOrigin } from "@/apps/admin/server/auth";
import { databasePool, query } from "@/lib/db";
import {
  decryptPaymentProviderSecret,
  encryptPaymentProviderSecret,
} from "@/lib/payments/providers/secret-crypto";
import {
  testPesapalCredentials,
  registerPesapalIpn,
  listPesapalIpns,
  type PesapalCredentials,
} from "@/lib/payments/providers/pesapal";
import type { PaymentEnvironment } from "@/lib/payments/providers/contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });

type ProviderConfigRow = {
  provider: string;
  environment: PaymentEnvironment;
  enabled: boolean;
  consumer_key_ciphertext: string | null;
  consumer_secret_ciphertext: string | null;
  encryption_key_version: string | null;
  ipn_id: string | null;
  ipn_url: string | null;
  ipn_notification_type: "GET" | "POST";
  config_version: string | number;
  credentials_tested_at: string | Date | null;
  ipn_registered_at: string | Date | null;
  last_test_status: "not_tested" | "succeeded" | "failed";
  last_test_message: string | null;
  checkout_flow_ready_at: string | Date | null;
  updated_at: string | Date;
};

type AuditRow = {
  id: string;
  environment: PaymentEnvironment;
  admin_name: string | null;
  action: string;
  changed_fields: string[];
  details: Record<string, unknown>;
  created_at: string | Date;
};

function isEnvironment(value: unknown): value is PaymentEnvironment {
  return value === "sandbox" || value === "production";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function credentialContext(environment: PaymentEnvironment, field: "consumer-key" | "consumer-secret") {
  return `pesapal:${environment}:${field}`;
}

function encryptionIsReady(): boolean {
  try {
    const marker = `health-${Date.now()}-${Math.random()}`;
    const encrypted = encryptPaymentProviderSecret(marker, "pesapal:admin:health-check");
    return decryptPaymentProviderSecret(encrypted, "pesapal:admin:health-check") === marker;
  } catch {
    return false;
  }
}

function publicIpnUrl(): string | null {
  const appUrl = process.env.APP_URL?.trim();
  if (!appUrl) return null;
  try {
    const parsed = new URL(appUrl);
    const hostname = parsed.hostname.toLowerCase();
    const hostnameForIpCheck = hostname.replace(/^\[|\]$/g, "");
    if (parsed.protocol !== "https:" || !hostname || isIP(hostnameForIpCheck)) return null;
    if (hostname === "localhost" || hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") || hostname.endsWith(".internal") ||
        hostname.endsWith(".test") || hostname.endsWith(".invalid")) return null;
    return new URL("/api/payments/pesapal/ipn", parsed.origin).toString();
  } catch {
    return null;
  }
}

function publicConfig(row: ProviderConfigRow | undefined, environment: PaymentEnvironment) {
  return {
    environment,
    enabled: Boolean(row?.enabled),
    credentialsConfigured: Boolean(row?.consumer_key_ciphertext && row?.consumer_secret_ciphertext),
    consumerKeySaved: Boolean(row?.consumer_key_ciphertext),
    consumerSecretSaved: Boolean(row?.consumer_secret_ciphertext),
    credentialsTested: Boolean(row?.credentials_tested_at) && row?.last_test_status === "succeeded",
    credentialsTestedAt: row?.credentials_tested_at ?? null,
    lastTestStatus: row?.last_test_status ?? "not_tested",
    lastTestMessage: row?.last_test_message ?? null,
    ipnRegistered: Boolean(row?.ipn_id && row?.ipn_url && row?.ipn_registered_at),
    ipnId: row?.ipn_id ?? null,
    ipnUrl: row?.ipn_url ?? null,
    ipnNotificationType: row?.ipn_notification_type ?? "GET",
    ipnRegisteredAt: row?.ipn_registered_at ?? null,
    checkoutFlowReady: Boolean(row?.checkout_flow_ready_at),
    configVersion: Number(row?.config_version ?? 0),
    updatedAt: row?.updated_at ?? null,
  };
}

async function persistConnectionTest(input: {
  adminId: string;
  environment: PaymentEnvironment;
  configVersion: number;
  succeeded: boolean;
  expiresAt?: string;
}): Promise<boolean> {
  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    const update = await client.query(
      `UPDATE public.payment_provider_configs
       SET enabled = CASE WHEN $3::boolean THEN enabled ELSE false END,
           credentials_tested_at = CASE WHEN $3::boolean THEN now() ELSE NULL END,
           last_test_status = CASE WHEN $3::boolean THEN 'succeeded' ELSE 'failed' END,
           last_test_message = CASE WHEN $3::boolean
             THEN 'Pesapal authentication succeeded.'
             ELSE 'Pesapal authentication failed or the provider could not be reached.'
           END,
           updated_by = $4::uuid,
           updated_at = now()
       WHERE provider = 'pesapal'
         AND environment = $1
         AND config_version = $2
       RETURNING config_version`,
      [input.environment, input.configVersion, input.succeeded, input.adminId],
    );

    if (!update.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }

    await client.query(
      `INSERT INTO public.payment_provider_config_audit
        (provider, environment, admin_user_id, action, changed_fields, details)
       VALUES ('pesapal', $1, $2::uuid, 'connection_tested',
               ARRAY[]::text[], $3::jsonb)`,
      [
        input.environment,
        input.adminId,
        JSON.stringify({
          result: input.succeeded ? "succeeded" : "failed",
          reason: input.succeeded ? undefined : "authentication_or_network_failure",
          tokenExpiresAt: input.expiresAt ?? null,
          configVersion: input.configVersion,
        }),
      ],
    );
    await client.query("COMMIT");
    return true;
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}

async function readConfig(environment: PaymentEnvironment): Promise<ProviderConfigRow | undefined> {
  const result = await query<ProviderConfigRow>(
    `SELECT provider, environment, enabled,
            consumer_key_ciphertext, consumer_secret_ciphertext,
            encryption_key_version, ipn_id, ipn_url,
            ipn_notification_type, config_version,
            credentials_tested_at, ipn_registered_at,
            last_test_status, last_test_message, checkout_flow_ready_at, updated_at
     FROM public.payment_provider_configs
     WHERE provider = 'pesapal' AND environment = $1
     LIMIT 1`,
    [environment],
  );
  return result.rows[0];
}

function credentialsFromRow(row: ProviderConfigRow): PesapalCredentials {
  if (!row.consumer_key_ciphertext || !row.consumer_secret_ciphertext) {
    throw new Error("Save both Pesapal credentials for this environment first.");
  }
  return {
    environment: row.environment,
    consumerKey: decryptPaymentProviderSecret(
      row.consumer_key_ciphertext,
      credentialContext(row.environment, "consumer-key"),
    ),
    consumerSecret: decryptPaymentProviderSecret(
      row.consumer_secret_ciphertext,
      credentialContext(row.environment, "consumer-secret"),
    ),
    ipnId: row.ipn_id,
  };
}

async function loadAdmin(request: Request) {
  if (!isSameOrigin(request)) {
    return { response: response({ ok: false, error: "Invalid request origin." }, 403), user: null };
  }
  const auth = await authenticateAdmin(request);
  if (auth.response) return { response: auth.response, user: null };
  if (!auth.user) return { response: response({ ok: false, error: "Administrator access is required." }, 403), user: null };
  return { response: null, user: auth.user };
}

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  try {
    const [rows, audit] = await Promise.all([
      query<ProviderConfigRow>(
        `SELECT provider, environment, enabled,
                consumer_key_ciphertext, consumer_secret_ciphertext,
                encryption_key_version, ipn_id, ipn_url,
                ipn_notification_type, config_version,
                credentials_tested_at, ipn_registered_at,
                last_test_status, last_test_message, checkout_flow_ready_at, updated_at
         FROM public.payment_provider_configs
         WHERE provider = 'pesapal'
         ORDER BY environment`,
      ),
      query<AuditRow>(
        `SELECT a.id::text AS id, a.environment,
                u.full_name AS admin_name, a.action,
                a.changed_fields, a.details, a.created_at
         FROM public.payment_provider_config_audit AS a
         LEFT JOIN public.users AS u ON u.id = a.admin_user_id
         WHERE a.provider = 'pesapal'
         ORDER BY a.created_at DESC
         LIMIT 30`,
      ),
    ]);

    const byEnvironment = new Map<PaymentEnvironment, ProviderConfigRow>();
    for (const row of rows.rows) byEnvironment.set(row.environment, row);
    return response({
      ok: true,
      encryptionReady: encryptionIsReady(),
      ipnCallbackUrl: publicIpnUrl(),
      environments: {
        sandbox: publicConfig(byEnvironment.get("sandbox"), "sandbox"),
        production: publicConfig(byEnvironment.get("production"), "production"),
      },
      audit: audit.rows.map((item) => ({
        id: item.id,
        environment: item.environment,
        adminName: item.admin_name || "Administrator",
        action: item.action,
        changedFields: item.changed_fields || [],
        details: item.details || {},
        createdAt: item.created_at,
      })),
    });
  } catch (cause) {
    if (isObject(cause) && cause.code === "42P01") {
      return response({
        ok: false,
        error: "The Pesapal configuration migration has not been applied to this database yet.",
      }, 503);
    }
    console.error("[SaMi Admin Pesapal configuration] Load failed.", cause instanceof Error ? cause.message : "unknown");
    return response({ ok: false, error: "Pesapal configuration could not be loaded." }, 503);
  }
}

export async function PUT(request: Request) {
  const auth = await loadAdmin(request);
  if (auth.response) return auth.response;
  if (!auth.user) return response({ ok: false, error: "Administrator access is required." }, 403);

  const body: unknown = await request.json().catch(() => null);
  if (!isObject(body) || !isEnvironment(body.environment)) {
    return response({ ok: false, error: "Choose Sandbox or Production before saving credentials." }, 400);
  }

  const consumerKey = typeof body.consumerKey === "string" ? body.consumerKey.trim() : "";
  const consumerSecret = typeof body.consumerSecret === "string" ? body.consumerSecret.trim() : "";
  if (consumerKey.length < 5 || consumerKey.length > 200 || consumerSecret.length < 5 || consumerSecret.length > 8192) {
    return response({ ok: false, error: "Enter both valid Pesapal credentials. Both fields are required when replacing credentials." }, 400);
  }

  const environment = body.environment;
  let encryptedKey: string;
  let encryptedSecret: string;
  try {
    encryptedKey = encryptPaymentProviderSecret(consumerKey, credentialContext(environment, "consumer-key"));
    encryptedSecret = encryptPaymentProviderSecret(consumerSecret, credentialContext(environment, "consumer-secret"));
  } catch {
    return response({
      ok: false,
      error: "SaMi's server-side integration encryption key is missing or invalid. Configure the key before saving payment credentials.",
    }, 503);
  }

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    const outstanding = await client.query(
      `SELECT id
       FROM public.payment_attempts
       WHERE provider='pesapal'
         AND provider_environment=$1
         AND status IN ('initiating','pending','verification_pending')
       LIMIT 1
       FOR UPDATE`,
      [environment],
    );
    if (outstanding.rowCount) {
      await client.query("ROLLBACK");
      return response({
        ok: false,
        error: "Credentials cannot be replaced while this environment has unresolved Pesapal payment attempts. Reconcile those attempts first.",
      }, 409);
    }
    // Increment the version inside the UPSERT itself. A preceding SELECT FOR
    // UPDATE cannot lock a row that does not exist yet; two first-time saves
    // could otherwise both write version 1 and let a stale connection test
    // certify the wrong credential pair.
    const saved = await client.query<{ config_version: string | number }>(
      `INSERT INTO public.payment_provider_configs
        (provider, environment, enabled,
         consumer_key_ciphertext, consumer_secret_ciphertext,
         encryption_key_version, ipn_id, ipn_url,
         ipn_notification_type, config_version,
         credentials_tested_at, ipn_registered_at,
         last_test_status, last_test_message, updated_by, updated_at)
       VALUES ('pesapal', $1, false, $2, $3, $4, NULL, NULL,
               'GET', 1, NULL, NULL, 'not_tested', NULL, $5::uuid, now())
       ON CONFLICT (provider, environment) DO UPDATE
       SET enabled=false,
           consumer_key_ciphertext=EXCLUDED.consumer_key_ciphertext,
           consumer_secret_ciphertext=EXCLUDED.consumer_secret_ciphertext,
           encryption_key_version=EXCLUDED.encryption_key_version,
           ipn_id=NULL,
           ipn_url=NULL,
           ipn_notification_type='GET',
           config_version=public.payment_provider_configs.config_version + 1,
           credentials_tested_at=NULL,
           ipn_registered_at=NULL,
           checkout_flow_ready_at=NULL,
           last_test_status='not_tested',
           last_test_message=NULL,
           updated_by=EXCLUDED.updated_by,
           updated_at=now()
       RETURNING config_version`,
      [environment, encryptedKey, encryptedSecret, encryptedKey.split(".", 1)[0], auth.user.id],
    );
    const configVersion = Number(saved.rows[0]?.config_version);
    if (!Number.isSafeInteger(configVersion) || configVersion < 1) {
      throw new Error("The saved Pesapal configuration version could not be confirmed.");
    }

    await client.query(
      `INSERT INTO public.payment_provider_config_audit
        (provider, environment, admin_user_id, action, changed_fields, details)
       VALUES ('pesapal', $1, $2::uuid, 'credentials_saved',
               ARRAY['consumer_key','consumer_secret']::text[], $3::jsonb)`,
      [environment, auth.user.id, JSON.stringify({ configVersion, enabled: false, ipnRegistrationReset: true })],
    );
    await client.query("COMMIT");
    return response({
      ok: true,
      message: `${environment === "sandbox" ? "Sandbox" : "Production"} credentials were encrypted and saved. The connection must be tested again, and the IPN must be registered for this credential set.`,
      configVersion,
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (isObject(cause) && cause.code === "42P01") {
      return response({ ok: false, error: "Apply the Pesapal foundation migration before saving credentials." }, 503);
    }
    console.error("[SaMi Admin Pesapal configuration] Credential save failed.", cause instanceof Error ? cause.message : "unknown");
    return response({ ok: false, error: "Pesapal credentials could not be saved." }, 503);
  } finally {
    client.release();
  }
}

export async function POST(request: Request) {
  const auth = await loadAdmin(request);
  if (auth.response) return auth.response;
  if (!auth.user) return response({ ok: false, error: "Administrator access is required." }, 403);

  const body: unknown = await request.json().catch(() => null);
  if (!isObject(body) || !isEnvironment(body.environment) || typeof body.action !== "string") {
    return response({ ok: false, error: "Choose a valid Pesapal configuration action and environment." }, 400);
  }

  const environment = body.environment;
  const action = body.action;

  if (action === "test_connection") {
    let row: ProviderConfigRow | undefined;
    try {
      row = await readConfig(environment);
    } catch (cause) {
      console.error("[SaMi Admin Pesapal configuration] Credential lookup failed.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "Pesapal configuration could not be read. Check the database and migration status, then retry." }, 503);
    }
    if (!row) return response({ ok: false, error: "Save both Pesapal credentials for this environment first." }, 409);

    let credentials: PesapalCredentials;
    try {
      credentials = credentialsFromRow(row);
    } catch {
      return response({ ok: false, error: "The saved credentials could not be decrypted. Check the server encryption key and re-save both credentials." }, 503);
    }

    const expectedVersion = Number(row.config_version);
    let test: Awaited<ReturnType<typeof testPesapalCredentials>>;
    try {
      test = await testPesapalCredentials(credentials);
    } catch {
      try {
        const recorded = await persistConnectionTest({
          adminId: auth.user.id,
          environment,
          configVersion: expectedVersion,
          succeeded: false,
        });
        if (!recorded) {
          return response({ ok: false, error: "The saved credentials changed while the connection test was running. Reload and test again." }, 409);
        }
      } catch (cause) {
        console.error("[SaMi Admin Pesapal configuration] Failed test result could not be recorded.", cause instanceof Error ? cause.message : "unknown");
        return response({ ok: false, error: "Pesapal authentication failed, but the result could not be recorded. Refresh the page and check the provider status before retrying." }, 503);
      }
      return response({
        ok: false,
        error: "Pesapal authentication failed or the provider could not be reached. Check the selected environment and both credentials, then retry.",
      }, 502);
    }

    try {
      const recorded = await persistConnectionTest({
        adminId: auth.user.id,
        environment,
        configVersion: expectedVersion,
        succeeded: true,
        expiresAt: test.expiresAt,
      });
      if (!recorded) {
        return response({ ok: false, error: "The saved credentials changed while the connection test was running. Reload and test again." }, 409);
      }
    } catch (cause) {
      console.error("[SaMi Admin Pesapal configuration] Successful test result could not be recorded.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "Pesapal authentication succeeded, but SaMi could not save the test result. Refresh the page before retrying." }, 503);
    }

    return response({ ok: true, message: "Pesapal authentication succeeded for this environment.", expiresAt: test.expiresAt });
  }

  if (action === "register_ipn") {
    let row: ProviderConfigRow | undefined;
    try {
      row = await readConfig(environment);
    } catch (cause) {
      console.error("[SaMi Admin Pesapal IPN] Configuration lookup failed.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "Pesapal configuration could not be read. Check the database and retry." }, 503);
    }
    if (!row) return response({ ok: false, error: "Save the credentials for this environment first." }, 409);
    if (!row.credentials_tested_at || row.last_test_status !== "succeeded") {
      return response({ ok: false, error: "Run a successful connection test before registering the IPN URL." }, 409);
    }
    const url = publicIpnUrl();
    if (!url) return response({ ok: false, error: "APP_URL must be configured as a public HTTPS origin before registering the IPN URL." }, 503);

    let credentials: PesapalCredentials;
    try {
      credentials = credentialsFromRow(row);
    } catch {
      return response({ ok: false, error: "Saved credentials could not be decrypted. Check the server encryption key and re-save both credentials." }, 503);
    }

    const expectedVersion = Number(row.config_version);
    let registration: Awaited<ReturnType<typeof registerPesapalIpn>>;
    try {
      // Pesapal advises registering one notification URL per environment.
      // Reuse an existing active GET registration instead of creating duplicates.
      const existing = await listPesapalIpns(credentials);
      const sameUrl = existing.filter((item) => item.url.replace(/\/$/, "") === url.replace(/\/$/, ""));
      const reusable = sameUrl.find((item) => item.active &&
        (item.notificationType === "GET" || item.notificationType === "unknown"));
      if (reusable) {
        // GetIpnList intentionally omits notification_type. Both GET and POST
        // are accepted by the SaMi receiver, so an existing URL can be reused.
        registration = {
          ipnId: reusable.ipnId,
          url,
          notificationType: row.ipn_id === reusable.ipnId ? row.ipn_notification_type : "GET",
          active: true,
        };
      } else if (sameUrl.length) {
        return response({
          ok: false,
          error: "Pesapal already has this notification URL registered with an inactive or incompatible notification type. Review the URL in your Pesapal dashboard before retrying; SaMi did not create a duplicate.",
        }, 409);
      } else {
        registration = await registerPesapalIpn(credentials, { url, notificationType: "GET" });
      }
    } catch (cause) {
      console.error("[SaMi Admin Pesapal IPN] Registration failed.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "SaMi could not safely check or register the public IPN URL. Confirm the Pesapal connection and registered URLs, then retry." }, 502);
    }

    if (registration.url !== url || !registration.ipnId) {
      return response({ ok: false, error: "Pesapal returned IPN details that did not match SaMi's registered URL." }, 502);
    }

    const client = await databasePool().connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE public.payment_provider_configs
         SET ipn_id=$3, ipn_url=$4, ipn_notification_type=$5,
             ipn_registered_at=now(), updated_by=$6::uuid, updated_at=now()
         WHERE provider='pesapal' AND environment=$1 AND config_version=$2
           AND credentials_tested_at IS NOT NULL AND last_test_status='succeeded'
         RETURNING config_version`,
        [environment, expectedVersion, registration.ipnId, registration.url, registration.notificationType, auth.user.id],
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return response({ ok: false, error: "Credentials changed while the IPN was being registered. Reload the page and register again." }, 409);
      }
      await client.query(
        `INSERT INTO public.payment_provider_config_audit
          (provider, environment, admin_user_id, action, changed_fields, details)
         VALUES ('pesapal', $1, $2::uuid, 'ipn_registered',
                 ARRAY['ipn_id','ipn_url','ipn_notification_type']::text[], $3::jsonb)`,
        [environment, auth.user.id, JSON.stringify({ ipnId: registration.ipnId, url: registration.url, notificationType: registration.notificationType, configVersion: expectedVersion })],
      );
      await client.query("COMMIT");
      return response({ ok: true, message: `Pesapal ${environment} IPN URL registered successfully. Provider activation remains locked until the complete checkout and settlement flow is released.` });
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[SaMi Admin Pesapal IPN] Registration could not be saved.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "Pesapal registered the IPN URL, but SaMi could not save its registration. Retry registration; Pesapal should return the existing IPN ID." }, 503);
    } finally {
      client.release();
    }
  }

  if (action === "enable" || action === "disable") {
    const client = await databasePool().connect();
    try {
      await client.query("BEGIN");
      const current = await client.query<ProviderConfigRow>(
        `SELECT provider, environment, enabled,
                consumer_key_ciphertext, consumer_secret_ciphertext,
                encryption_key_version, ipn_id, ipn_url,
                ipn_notification_type, config_version,
                credentials_tested_at, ipn_registered_at,
                last_test_status, last_test_message, checkout_flow_ready_at, updated_at
         FROM public.payment_provider_configs
         WHERE provider='pesapal' AND environment=$1
         FOR UPDATE`,
        [environment],
      );
      const row = current.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return response({ ok: false, error: "Save and test the Pesapal credentials before changing provider status." }, 409);
      }

      if (action === "enable" && !(
        row.consumer_key_ciphertext && row.consumer_secret_ciphertext &&
        row.credentials_tested_at && row.last_test_status === "succeeded" &&
        row.ipn_id && row.ipn_url && row.ipn_registered_at &&
        row.checkout_flow_ready_at
      )) {
        await client.query("ROLLBACK");
        return response({
          ok: false,
          error: "This environment cannot be enabled until credentials are tested, its IPN is registered, and the complete checkout/settlement release is explicitly marked ready.",
        }, 409);
      }

      await client.query(
        `UPDATE public.payment_provider_configs
         SET enabled=$2, updated_by=$3::uuid, updated_at=now()
         WHERE provider='pesapal' AND environment=$1`,
        [environment, action === "enable", auth.user.id],
      );
      await client.query(
        `INSERT INTO public.payment_provider_config_audit
          (provider, environment, admin_user_id, action, changed_fields, details)
         VALUES ('pesapal', $1, $2::uuid, $3, ARRAY['enabled']::text[], $4::jsonb)`,
        [environment, auth.user.id, action === "enable" ? "provider_enabled" : "provider_disabled", JSON.stringify({ enabled: action === "enable" })],
      );
      await client.query("COMMIT");
      return response({ ok: true, enabled: action === "enable", message: action === "enable" ? "Pesapal has been enabled for this environment." : "Pesapal has been disabled for this environment." });
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[SaMi Admin Pesapal configuration] Provider status change failed.", cause instanceof Error ? cause.message : "unknown");
      return response({ ok: false, error: "Pesapal provider status could not be changed." }, 503);
    } finally {
      client.release();
    }
  }

  return response({ ok: false, error: "Unsupported Pesapal configuration action." }, 400);
}
