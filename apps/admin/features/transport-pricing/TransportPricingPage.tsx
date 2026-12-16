"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Brand from "@/components/Brand";

type Category = "pickup_delivery" | "shopping";
type TransportType = "bicycle" | "motorbike" | "vehicle";

type PricingDraft = {
  baseFare: string;
  distanceRatePerKm: string;
  minimumFare: string;
  enabled: boolean;
};

type ApiPricingRow = {
  category?: unknown;
  transportType?: unknown;
  transport_type?: unknown;
  baseFare?: unknown;
  base_fare?: unknown;
  distanceRatePerKm?: unknown;
  distance_rate_per_km?: unknown;
  minimumFare?: unknown;
  minimum_fare?: unknown;
  enabled?: unknown;
};

type ApiResponse = {
  ok: boolean;
  error?: string;
  pricing?: ApiPricingRow[];
};

const categories: {
  value: Category;
  label: string;
  description: string;
}[] = [
  {
    value: "pickup_delivery",
    label: "Pick up and deliver",
    description: "Transport pricing for regular pickup and delivery errands.",
  },
  {
    value: "shopping",
    label: "Shop and deliver",
    description: "Transport pricing for errands that require shopping.",
  },
];

const transportTypes: {
  value: TransportType;
  label: string;
  description: string;
}[] = [
  {
    value: "bicycle",
    label: "Bicycle",
    description: "Bicycle Runner",
  },
  {
    value: "motorbike",
    label: "Motorbike",
    description: "Motorbike Runner",
  },
  {
    value: "vehicle",
    label: "Vehicle",
    description: "Car or van Runner",
  },
];

const fieldStyle: React.CSSProperties = {
  width: "100%",
  minHeight: 42,
  padding: "9px 12px",
  border: "1px solid #CBD5E1",
  borderRadius: 9,
  background: "#FFFFFF",
  color: "#142B3A",
};

const emptyDraft = (): PricingDraft => ({
  baseFare: "0",
  distanceRatePerKm: "0",
  minimumFare: "0",
  enabled: false,
});

function makeKey(category: Category, transportType: TransportType) {
  return `${category}:${transportType}`;
}

function numericValue(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalisePricing(rows: ApiPricingRow[]): Record<string, PricingDraft> {
  const result: Record<string, PricingDraft> = {};

  for (const category of categories) {
    for (const transport of transportTypes) {
      result[makeKey(category.value, transport.value)] = emptyDraft();
    }
  }

  for (const row of rows) {
    const category = String(row.category ?? "") as Category;
    const transportType = String(
      row.transportType ?? row.transport_type ?? "",
    ) as TransportType;

    if (
      !categories.some((item) => item.value === category) ||
      !transportTypes.some((item) => item.value === transportType)
    ) {
      continue;
    }

    result[makeKey(category, transportType)] = {
      baseFare: String(
        numericValue(row.baseFare ?? row.base_fare),
      ),
      distanceRatePerKm: String(
        numericValue(
          row.distanceRatePerKm ?? row.distance_rate_per_km,
        ),
      ),
      minimumFare: String(
        numericValue(row.minimumFare ?? row.minimum_fare),
      ),
      enabled: row.enabled === true,
    };
  }

  return result;
}

export default function TransportPricingPage() {
  const [drafts, setDrafts] = useState<Record<string, PricingDraft>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadPricing() {
    setLoading(true);
    setError("");

    try {
      const response = await fetch("/api/admin/transport-pricing", {
        credentials: "same-origin",
        cache: "no-store",
      });

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = (await response.json()) as ApiResponse;

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not load transport pricing.");
      }

      setDrafts(
        normalisePricing(
          Array.isArray(data.pricing) ? data.pricing : [],
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Transport pricing could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadPricing();
  }, []);

  function updateDraft(
    key: string,
    changes: Partial<PricingDraft>,
  ) {
    setDrafts((current) => ({
      ...current,
      [key]: {
        ...(current[key] ?? emptyDraft()),
        ...changes,
      },
    }));
  }

  async function savePricing(
    category: Category,
    transportType: TransportType,
  ) {
    const key = makeKey(category, transportType);
    const draft = drafts[key] ?? emptyDraft();

    const baseFare = Number(draft.baseFare);
    const distanceRatePerKm = Number(draft.distanceRatePerKm);
    const minimumFare = Number(draft.minimumFare);

    if (
      !Number.isFinite(baseFare) ||
      !Number.isFinite(distanceRatePerKm) ||
      !Number.isFinite(minimumFare) ||
      baseFare < 0 ||
      distanceRatePerKm < 0 ||
      minimumFare < 0
    ) {
      setError("Enter valid pricing amounts. Values cannot be negative.");
      return;
    }

    if (
      draft.enabled &&
      baseFare === 0 &&
      distanceRatePerKm === 0 &&
      minimumFare === 0
    ) {
      setError(
        "Enter at least one non-zero fare before enabling this transport option.",
      );
      return;
    }

    setBusyKey(key);
    setError("");
    setNotice("");

    try {
      const response = await fetch("/api/admin/transport-pricing", {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          category,
          transportType,
          baseFare,
          distanceRatePerKm,
          minimumFare,
          enabled: draft.enabled,
        }),
      });

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = await response.json();

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not save transport pricing.");
      }

      await loadPricing();

      const transportLabel =
        transportTypes.find((item) => item.value === transportType)?.label ??
        transportType;

      setNotice(`${transportLabel} pricing saved successfully.`);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Transport pricing could not be saved.",
      );
    } finally {
      setBusyKey("");
    }
  }

  async function logout() {
    try {
      const response = await fetch("/api/admin/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });

      if (response.ok) {
        window.location.assign("/admin/login");
      } else {
        setError("Administrator sign-out could not be completed.");
      }
    } catch {
      setError("Administrator sign-out could not be completed.");
    }
  }

  const allDrafts = Object.values(drafts);
  const enabledCount = allDrafts.filter((item) => item.enabled).length;

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <Brand />
          <div className="product-tag">ADMIN WORKSPACE</div>
        </div>

        <div className="workspace-label">WORKSPACE</div>

        <nav className="sidebar-nav" aria-label="Admin navigation">
          <Link className="nav-item" href="/admin">
            <span className="nav-glyph">⌂</span>
            Overview
          </Link>

          <div className="workspace-label">OPERATIONS</div>

          <Link className="nav-item" href="/admin/errands">
            <span className="nav-glyph">↗</span>
            Errands
          </Link>

          <Link className="nav-item" href="/admin/runner-applications">
            <span className="nav-glyph">♙</span>
            Runner applications
          </Link>

          <Link className="nav-item" href="/admin/runner-vehicle-changes">
            <span className="nav-glyph">◈</span>
            Vehicle changes
          </Link>

          <Link
            className="nav-item current"
            href="/admin/transport-pricing"
            aria-current="page"
          >
            <span className="nav-glyph">₤</span>
            Transport pricing
          </Link>

          <Link className="nav-item" href="/admin/customer-rating-reasons">
            <span className="nav-glyph">★</span>
            Customer rating reasons
          </Link>

          <div className="workspace-label">ACCOUNT</div>

          <Link className="nav-item" href="/admin/security">
            <span className="nav-glyph">⚙</span>
            Security settings
          </Link>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <div className="avatar">SA</div>
            <div className="sidebar-profile-copy">
              <b>SaMi Administrator</b>
              <small>Admin workspace</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <Link href="/admin">Admin</Link>
            <span>/</span>
            <strong>Transport pricing</strong>
          </nav>

          <div className="topbar-actions">
            <span className="account-pill">
              <i />
              Admin session
            </span>

            <button
              className="button ghost"
              type="button"
              onClick={logout}
            >
              Sign out
            </button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">SERVICE CONFIGURATION</div>
              <h1>Transport pricing</h1>
              <p>
                Configure the fares used to calculate customer transport
                quotes for each errand category and Runner transport type.
              </p>
            </div>

            <div className="page-heading-actions">
              <button
                type="button"
                className="button ghost"
                onClick={() => void loadPricing()}
                disabled={loading || Boolean(busyKey)}
              >
                {loading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="view-stack">
            {error ? (
              <div className="alert error" role="alert">
                {error}
              </div>
            ) : null}

            {notice ? (
              <div className="alert" role="status">
                {notice}
              </div>
            ) : null}

            <div className="metrics-grid three">
              <section className="metric-card">
                <div className="metric-label">Pricing configurations</div>
                <div className="metric-value">{allDrafts.length}</div>
              </section>

              <section className="metric-card">
                <div className="metric-label">Enabled options</div>
                <div className="metric-value">{enabledCount}</div>
              </section>

              <section className="metric-card">
                <div className="metric-label">Unavailable options</div>
                <div className="metric-value">
                  {Math.max(0, allDrafts.length - enabledCount)}
                </div>
              </section>
            </div>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>How transport fares work</h2>
                  <p>
                    Each transport option has its own base fare, distance
                    rate and minimum fare. The customer quote is calculated
                    using the configured values and the route distance.
                  </p>
                </div>
              </div>

              <div className="detail-info-grid">
                <div>
                  <small>Base fare</small>
                  <b>Initial charge</b>
                </div>
                <div>
                  <small>Distance rate</small>
                  <b>Charge per kilometre</b>
                </div>
                <div>
                  <small>Minimum fare</small>
                  <b>Lowest permitted quote</b>
                </div>
                <div>
                  <small>Status</small>
                  <b>Enabled options can be quoted</b>
                </div>
              </div>
            </section>

            {loading ? (
              <section className="surface-card">
                <p className="muted">Loading transport pricing…</p>
              </section>
            ) : (
              categories.map((category) => (
                <section className="surface-card" key={category.value}>
                  <div className="surface-heading">
                    <div>
                      <h2>{category.label}</h2>
                      <p>{category.description}</p>
                    </div>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(min(100%, 270px), 1fr))",
                      gap: 16,
                    }}
                  >
                    {transportTypes.map((transport) => {
                      const key = makeKey(category.value, transport.value);
                      const draft = drafts[key] ?? emptyDraft();
                      const saving = busyKey === key;

                      return (
                        <article
                          key={key}
                          style={{
                            border: "1px solid #E2E8F0",
                            borderRadius: 14,
                            padding: 18,
                            background: "#FFFFFF",
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "flex-start",
                              justifyContent: "space-between",
                              gap: 12,
                              marginBottom: 18,
                            }}
                          >
                            <div>
                              <h3
                                style={{
                                  margin: 0,
                                  color: "#142B3A",
                                  fontSize: 17,
                                }}
                              >
                                {transport.label}
                              </h3>
                              <p
                                style={{
                                  margin: "5px 0 0",
                                  color: "#64748B",
                                  fontSize: 13,
                                }}
                              >
                                {transport.description}
                              </p>
                            </div>

                            <span
                              className={
                                draft.enabled
                                  ? "status-badge positive"
                                  : "status-badge neutral"
                              }
                            >
                              {draft.enabled ? "Enabled" : "Disabled"}
                            </span>
                          </div>

                          <div style={{ display: "grid", gap: 13 }}>
                            <label>
                              <span
                                style={{
                                  display: "block",
                                  marginBottom: 6,
                                  color: "#475569",
                                  fontSize: 13,
                                  fontWeight: 600,
                                }}
                              >
                                Base fare (KSh)
                              </span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={draft.baseFare}
                                onChange={(event) =>
                                  updateDraft(key, {
                                    baseFare: event.target.value,
                                  })
                                }
                                style={fieldStyle}
                              />
                            </label>

                            <label>
                              <span
                                style={{
                                  display: "block",
                                  marginBottom: 6,
                                  color: "#475569",
                                  fontSize: 13,
                                  fontWeight: 600,
                                }}
                              >
                                Distance rate per km (KSh)
                              </span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={draft.distanceRatePerKm}
                                onChange={(event) =>
                                  updateDraft(key, {
                                    distanceRatePerKm: event.target.value,
                                  })
                                }
                                style={fieldStyle}
                              />
                            </label>

                            <label>
                              <span
                                style={{
                                  display: "block",
                                  marginBottom: 6,
                                  color: "#475569",
                                  fontSize: 13,
                                  fontWeight: 600,
                                }}
                              >
                                Minimum fare (KSh)
                              </span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={draft.minimumFare}
                                onChange={(event) =>
                                  updateDraft(key, {
                                    minimumFare: event.target.value,
                                  })
                                }
                                style={fieldStyle}
                              />
                            </label>
                          </div>

                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 12,
                              marginTop: 20,
                              paddingTop: 15,
                              borderTop: "1px solid #E2E8F0",
                            }}
                          >
                            <label
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 9,
                                color: "#334155",
                                fontSize: 14,
                                fontWeight: 600,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={draft.enabled}
                                onChange={(event) =>
                                  updateDraft(key, {
                                    enabled: event.target.checked,
                                  })
                                }
                              />
                              Available to customers
                            </label>

                            <button
                              type="button"
                              className="button small"
                              disabled={Boolean(busyKey)}
                              onClick={() =>
                                void savePricing(
                                  category.value,
                                  transport.value,
                                )
                              }
                            >
                              {saving ? "Saving…" : "Save"}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>

          <footer className="app-footer">
            <span>SaMi Administration</span>
            <span>Transport configuration</span>
          </footer>
        </main>
      </div>
    </div>
  );
}