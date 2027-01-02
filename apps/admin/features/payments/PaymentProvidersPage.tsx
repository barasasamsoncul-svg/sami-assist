"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import Link from "next/link";

type Environment = "sandbox" | "production";
type ConfigView = {
  environment: Environment;
  enabled: boolean;
  credentialsConfigured: boolean;
  consumerKeySaved: boolean;
  consumerSecretSaved: boolean;
  credentialsTested: boolean;
  credentialsTestedAt: string | null;
  lastTestStatus: "not_tested" | "succeeded" | "failed";
  lastTestMessage: string | null;
  ipnRegistered: boolean;
  ipnId: string | null;
  ipnUrl: string | null;
  ipnNotificationType: "GET" | "POST";
  ipnRegisteredAt: string | null;
  checkoutFlowReady: boolean;
  configVersion: number;
  updatedAt: string | null;
};
type AuditEntry = {
  id: string;
  environment: Environment;
  adminName: string;
  action: string;
  changedFields: string[];
  details: Record<string, unknown>;
  createdAt: string;
};
type ProviderData = {
  ok: true;
  encryptionReady: boolean;
  ipnCallbackUrl: string | null;
  environments: Record<Environment, ConfigView>;
  audit: AuditEntry[];
};
type Notice = { tone: "success" | "error" | "info"; message: string };

const initialDrafts: Record<Environment, { consumerKey: string; consumerSecret: string }> = {
  sandbox: { consumerKey: "", consumerSecret: "" },
  production: { consumerKey: "", consumerSecret: "" },
};

function displayDate(value: string | null | undefined): string {
  if (!value) return "Not yet";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleString();
}

function actionLabel(action: string): string {
  const labels: Record<string, string> = {
    credentials_saved: "Credentials saved",
    connection_tested: "Connection tested",
    ipn_registered: "IPN registered",
    provider_enabled: "Provider enabled",
    provider_disabled: "Provider disabled",
  };
  return labels[action] || action.replaceAll("_", " ");
}

export default function PaymentProvidersPage() {
  const [data, setData] = useState<ProviderData | null>(null);
  const [drafts, setDrafts] = useState(initialDrafts);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await fetch("/api/admin/payments/providers/pesapal", {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const payload = await result.json().catch(() => null);
      if (!result.ok || !payload?.ok) {
        throw new Error(payload?.error || "Payment provider configuration could not be loaded.");
      }
      setData(payload as ProviderData);
    } catch (cause) {
      setNotice({
        tone: "error",
        message: cause instanceof Error ? cause.message : "Payment provider configuration could not be loaded.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function changeDraft(environment: Environment, field: "consumerKey" | "consumerSecret", value: string) {
    setDrafts((current) => ({
      ...current,
      [environment]: { ...current[environment], [field]: value },
    }));
  }

  async function sendRequest(method: "PUT" | "POST", body: Record<string, unknown>) {
    const result = await fetch("/api/admin/payments/providers/pesapal", {
      method,
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await result.json().catch(() => null);
    if (!result.ok || !payload?.ok) {
      throw new Error(payload?.error || "The payment provider request failed.");
    }
    return payload as { message?: string; expiresAt?: string };
  }

  async function saveCredentials(environment: Environment, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = drafts[environment];
    if (!draft.consumerKey.trim() || !draft.consumerSecret.trim()) {
      setNotice({ tone: "error", message: "Enter both the Consumer Key and Consumer Secret to replace the saved credential pair." });
      return;
    }

    setBusy(`${environment}:save`);
    setNotice(null);
    try {
      const result = await sendRequest("PUT", {
        environment,
        consumerKey: draft.consumerKey,
        consumerSecret: draft.consumerSecret,
      });
      setDrafts((current) => ({ ...current, [environment]: { consumerKey: "", consumerSecret: "" } }));
      setNotice({ tone: "success", message: result.message || "Credentials saved." });
      await refresh();
    } catch (cause) {
      setNotice({ tone: "error", message: cause instanceof Error ? cause.message : "Credentials could not be saved." });
    } finally {
      setBusy(null);
    }
  }

  async function runAction(environment: Environment, action: "test_connection" | "register_ipn" | "enable" | "disable") {
    const current = data?.environments[environment];
    if (!current) return;
    if (action === "enable" && environment === "production") {
      const confirmed = window.confirm("Enable Pesapal Production? Only proceed after the IPN receiver and live checkout flow have been deployed and verified.");
      if (!confirmed) return;
    }

    setBusy(`${environment}:${action}`);
    setNotice(null);
    try {
      const result = await sendRequest("POST", { environment, action });
      setNotice({ tone: "success", message: result.message || "Payment provider setting updated." });
      await refresh();
    } catch (cause) {
      setNotice({ tone: "error", message: cause instanceof Error ? cause.message : "The requested action failed." });
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  function renderEnvironment(environment: Environment) {
    const config = data?.environments[environment];
    if (!config) return null;
    const isSandbox = environment === "sandbox";
    const heading = isSandbox ? "Sandbox" : "Production";
    const enabled = config.enabled;
    const canEnable = config.credentialsTested && config.ipnRegistered && config.checkoutFlowReady;

    return (
      <section key={environment} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-semibold tracking-tight text-slate-900">{heading}</h2>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${isSandbox ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700"}`}>
                {isSandbox ? "Test environment" : "Live environment"}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-600">
              {isSandbox
                ? "Use Pesapal sandbox credentials for test transactions."
                : "Use production credentials only when the complete payment flow is ready for real Customers."}
            </p>
          </div>
          <div className={`rounded-full px-3 py-1.5 text-sm font-semibold ${enabled ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
            {enabled ? "Enabled" : "Disabled"}
          </div>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Credentials</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{config.credentialsConfigured ? "Saved · encrypted" : "Not configured"}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Connection test</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">
              {config.lastTestStatus === "succeeded" ? "Successful" : config.lastTestStatus === "failed" ? "Failed" : "Not tested"}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">IPN registration</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{config.ipnRegistered ? "Registered" : "Pending next phase"}</p>
          </div>
        </div>

        <form onSubmit={(event) => void saveCredentials(environment, event)} className="mt-6 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Pesapal API credentials</h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {config.credentialsConfigured
                ? "A credential pair is already stored. Enter both values only when replacing the pair. Saved values are never returned to this screen."
                : "Enter the Consumer Key and Consumer Secret supplied for this Pesapal environment."}
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">Consumer Key</span>
              <input
                type="password"
                autoComplete="off"
                value={drafts[environment].consumerKey}
                onChange={(event) => changeDraft(environment, "consumerKey", event.target.value)}
                placeholder={config.consumerKeySaved ? "Saved — enter a new key to replace" : "Pesapal Consumer Key"}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-slate-700">Consumer Secret</span>
              <input
                type="password"
                autoComplete="new-password"
                value={drafts[environment].consumerSecret}
                onChange={(event) => changeDraft(environment, "consumerSecret", event.target.value)}
                placeholder={config.consumerSecretSaved ? "Saved — enter a new secret to replace" : "Pesapal Consumer Secret"}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-100"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={busy !== null || !data?.encryptionReady}
              className="rounded-xl bg-[#000535] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-950 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === `${environment}:save` ? "Saving securely…" : "Save credentials"}
            </button>
            <button
              type="button"
              disabled={busy !== null || !config.credentialsConfigured}
              onClick={() => void runAction(environment, "test_connection")}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === `${environment}:test_connection` ? "Testing…" : "Test connection"}
            </button>
            {!config.ipnRegistered && (
              <button
                type="button"
                disabled={busy !== null || !config.credentialsTested}
                onClick={() => void runAction(environment, "register_ipn")}
                className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-900 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === `${environment}:register_ipn` ? "Registering IPN…" : "Register IPN URL"}
              </button>
            )}
          </div>
        </form>

        <div className="mt-6 rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Provider activation</h3>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                {config.credentialsTestedAt
                  ? `Last successful authentication: ${displayDate(config.credentialsTestedAt)}`
                  : "A successful connection test is required before activation."}
              </p>
            </div>
            {enabled ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void runAction(environment, "disable")}
                className="rounded-xl border border-rose-200 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                {busy === `${environment}:disable` ? "Disabling…" : "Disable provider"}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy !== null || !canEnable}
                onClick={() => void runAction(environment, "enable")}
                className="rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === `${environment}:enable` ? "Enabling…" : "Enable provider"}
              </button>
            )}
          </div>
          {!config.ipnRegistered && !enabled && (
            <p className="mt-3 text-xs leading-5 text-amber-800">
              Register the public IPN URL after the receiver has been deployed. Registration alone does not activate online payments.
            </p>
          )}
          {config.ipnRegistered && !config.checkoutFlowReady && !enabled && (
            <p className="mt-3 text-xs leading-5 text-amber-800">
              IPN registration is complete. Provider activation remains locked until Customer checkout, settlement, status polling and recovery have passed the release checks.
            </p>
          )}
          {config.lastTestMessage && (
            <p className={`mt-3 text-xs ${config.lastTestStatus === "failed" ? "text-rose-700" : "text-slate-500"}`}>
              {config.lastTestMessage}
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
          <span>Configuration version: {config.configVersion || "Not saved"}</span>
          <span>Last updated: {displayDate(config.updatedAt)}</span>
          <span>IPN: {config.ipnId ? `${config.ipnId} · ${config.ipnNotificationType}` : "Not registered"}</span>
        </div>
      </section>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        <Link href="/admin" className="text-sm font-medium text-slate-600 transition hover:text-slate-950">
          ← Back to Admin
        </Link>

        <header className="mb-7 mt-6">
          <div className="text-xs font-semibold uppercase tracking-[0.16em] text-blue-800">Payments · Provider management</div>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-950">Pesapal configuration</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
            Manage independent Sandbox and Production credentials, verify connectivity, and review configuration changes. Cash payments and existing M-PESA records remain separate.
          </p>
        </header>

        {notice && (
          <div className={`mb-5 rounded-xl border px-4 py-3 text-sm ${notice.tone === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : notice.tone === "error" ? "border-rose-200 bg-rose-50 text-rose-900" : "border-blue-200 bg-blue-50 text-blue-900"}`} role="status">
            {notice.message}
          </div>
        )}

        <section className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-sm font-bold text-amber-900">!</span>
            <div>
              <h2 className="text-sm font-semibold text-amber-950">Checkout is not switched to Pesapal yet</h2>
              <p className="mt-1 text-sm leading-6 text-amber-900">
                This phase registers the public IPN and records server-verified transaction status. It does not settle errand payments, release Runner dispatch or switch Customer checkout. Provider activation remains locked until the full checkout and settlement release is complete. Do not enter credentials in chat, source files, or Git.
              </p>
            </div>
          </div>
        </section>

        <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Server encryption status</h2>
              <p className="mt-1 text-xs text-slate-500">Credential encryption uses the AES-256-GCM key configured on the server.</p>
            </div>
            {loading ? (
              <span className="text-sm text-slate-500">Checking…</span>
            ) : data?.encryptionReady ? (
              <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">Encryption key ready</span>
            ) : (
              <span className="rounded-full bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800">Encryption key missing or invalid</span>
            )}
          </div>
          {!data?.encryptionReady && !loading && (
            <p className="mt-3 text-xs leading-5 text-rose-700">
              Configure <code>SAMI_INTEGRATION_ENCRYPTION_KEY_VERSION</code> and the matching <code>SAMI_INTEGRATION_ENCRYPTION_KEY_1</code> in the server environment before saving credentials. Never display or share the key value.
            </p>
          )}
          <div className="mt-4 border-t border-slate-100 pt-3">
            <p className="text-xs font-medium text-slate-600">Reserved public IPN endpoint</p>
            <code className="mt-1 block break-all text-xs text-slate-800">{data?.ipnCallbackUrl || "APP_URL must be configured as a public HTTPS URL."}</code>
          </div>
        </section>

        {loading && !data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading payment provider configuration…</div>
        ) : data ? (
          <div className="space-y-5">
            {renderEnvironment("sandbox")}
            {renderEnvironment("production")}
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Configuration could not be loaded. Confirm the Phase 1 database migration has been applied to this environment, then refresh this page.
            <button type="button" onClick={() => void refresh()} className="ml-2 font-semibold text-blue-800 underline">Retry</button>
          </div>
        )}

        <section className="mt-7 rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Configuration audit history</h2>
              <p className="mt-1 text-sm text-slate-500">Credential values and encrypted payloads are never written to the audit log.</p>
            </div>
            <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              Refresh
            </button>
          </div>
          {data?.audit.length ? (
            <div className="mt-4 divide-y divide-slate-100">
              {data.audit.map((entry) => (
                <div key={entry.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900">{actionLabel(entry.action)} · {entry.environment}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{entry.adminName}{entry.changedFields.length ? ` · ${entry.changedFields.join(", ")}` : ""}</p>
                  </div>
                  <time className="text-xs text-slate-500">{displayDate(entry.createdAt)}</time>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-4 rounded-xl bg-slate-50 px-4 py-5 text-sm text-slate-500">No Pesapal configuration changes have been recorded yet.</p>
          )}
        </section>

        <p className="mt-5 text-xs leading-5 text-slate-500">
          Replacing credentials automatically disables the environment, clears its previous test result and IPN binding, and requires a fresh connection test before later activation.
        </p>
      </div>
    </main>
  );
}
