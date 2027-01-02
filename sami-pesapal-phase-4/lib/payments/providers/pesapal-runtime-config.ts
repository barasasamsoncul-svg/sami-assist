import "server-only";

import { query } from "@/lib/db";
import { decryptPaymentProviderSecret } from "@/lib/payments/providers/secret-crypto";
import type { PaymentEnvironment } from "@/lib/payments/providers/contracts";
import type { PesapalCredentials } from "@/lib/payments/providers/pesapal";

export type PesapalRuntimeConfig = {
  environment: PaymentEnvironment;
  configVersion: number;
  ipnId: string;
  credentials: PesapalCredentials;
};

type ConfigRow = {
  environment: PaymentEnvironment;
  enabled: boolean;
  consumer_key_ciphertext: string | null;
  consumer_secret_ciphertext: string | null;
  config_version: string | number;
  ipn_id: string | null;
  ipn_url: string | null;
  credentials_tested_at: string | Date | null;
  ipn_registered_at: string | Date | null;
  last_test_status: string;
  checkout_flow_ready_at: string | Date | null;
};

export function getPesapalRuntimeEnvironment(): PaymentEnvironment {
  const deployment = process.env.VERCEL_ENV?.trim().toLowerCase();
  if (deployment === "production") return "production";
  if (deployment === "preview" || deployment === "development") return "sandbox";
  return process.env.NODE_ENV === "production" ? "production" : "sandbox";
}

export async function loadEnabledPesapalConfig(
  environment: PaymentEnvironment = getPesapalRuntimeEnvironment(),
): Promise<PesapalRuntimeConfig | null> {
  const result = await query<ConfigRow>(
    `SELECT environment, enabled, consumer_key_ciphertext,
            consumer_secret_ciphertext, config_version, ipn_id, ipn_url,
            credentials_tested_at, ipn_registered_at, last_test_status,
            checkout_flow_ready_at
     FROM public.payment_provider_configs
     WHERE provider='pesapal' AND environment=$1
     LIMIT 1`,
    [environment],
  );
  const row = result.rows[0];
  if (!row || !row.enabled || !row.checkout_flow_ready_at ||
      !row.credentials_tested_at || row.last_test_status !== "succeeded" ||
      !row.ipn_id || !row.ipn_url || !row.ipn_registered_at ||
      !row.consumer_key_ciphertext || !row.consumer_secret_ciphertext) {
    return null;
  }

  const keyContext = `pesapal:${environment}:consumer-key`;
  const secretContext = `pesapal:${environment}:consumer-secret`;
  const consumerKey = decryptPaymentProviderSecret(row.consumer_key_ciphertext, keyContext);
  const consumerSecret = decryptPaymentProviderSecret(row.consumer_secret_ciphertext, secretContext);
  const configVersion = Number(row.config_version);
  if (!Number.isSafeInteger(configVersion) || configVersion < 1) {
    throw new Error("Pesapal configuration version is invalid.");
  }

  return {
    environment,
    configVersion,
    ipnId: row.ipn_id,
    credentials: { environment, consumerKey, consumerSecret, ipnId: row.ipn_id },
  };
}
