"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import Brand from "@/components/Brand";

type RunnerServiceType = "pickup_deliver" | "shop_deliver";

type ErrandAssignment = {
  jobStatus: string;
  runnerId: string | null;
  runnerName: string | null;
  offerStatus: string | null;
  offerExpiresAt: string | null;
  completionSubmittedAt: string | null;
  completedAt: string | null;
} | null;

type AdminErrand = {
  id: string;
  publicCode: string;
  title: string;
  category: string;
  runnerServiceType: RunnerServiceType;
  description: string;
  status: string;
  hasLegacyProviderAssignment: boolean;
  serviceArea: string | null;
  pickupLocation: string | null;
  pickupCoordinates: {
    latitude: number | null;
    longitude: number | null;
  };
  destinationLocation: string | null;
  destinationCoordinates: {
    latitude: number | null;
    longitude: number | null;
  };
  distanceKm: number | null;
  serviceFeeAmount: number | null;
  runnerPayoutAmount: number | null;
  currency: string;
  paymentStatus: string;
  createdAt: string;
  customer: {
    name: string;
    email: string | null;
    phone: string | null;
  };
  assignment: ErrandAssignment;
};

type ErrandsResponse = {
  ok?: boolean;
  error?: string;
  errands?: AdminErrand[];
};

type Props = {
  adminName?: string;
};

type StatusPresentation = {
  label: string;
  className: string;
};

function readable(value: string | null | undefined) {
  if (!value) return "Not provided";

  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function serviceLabel(value: RunnerServiceType) {
  return value === "shop_deliver"
    ? "Shop & Deliver"
    : "Pick Up & Deliver";
}

function formatDate(value: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Not available";
  }

  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatMoney(value: number | null, currency: string) {
  if (value === null || !Number.isFinite(value)) {
    return "Not set";
  }

  try {
    return new Intl.NumberFormat("en-KE", {
      style: "currency",
      currency: currency || "KES",
      maximumFractionDigits: 0,
    }).format(value);
  } catch {
    return `${value.toLocaleString("en-KE")} ${currency || "KES"}`;
  }
}

function getAssignmentLabel(errand: AdminErrand): StatusPresentation {
  const assignment = errand.assignment;

  // Customer confirmation is the final authority for customer-side completion.
  if (errand.status === "completed") {
    return {
      label: "Completed — Customer confirmed",
      className: "positive",
    };
  }

  if (errand.status === "disputed") {
    return {
      label: "Disputed — Requires review",
      className: "attention",
    };
  }

  if (errand.status === "cancelled") {
    return {
      label: "Cancelled",
      className: "negative",
    };
  }

  // The Runner has finished their part.
  // The Customer must still confirm or raise a dispute.
  if (errand.status === "completion_submitted") {
    return {
      label: "Awaiting customer confirmation",
      className: "attention",
    };
  }

  if (assignment?.jobStatus === "offered") {
    const expiresAt = assignment.offerExpiresAt
      ? new Date(assignment.offerExpiresAt).getTime()
      : 0;

    if (expiresAt > 0 && expiresAt <= Date.now()) {
      return {
        label: "Offer expired — Dispatch retry pending",
        className: "attention",
      };
    }

    return {
      label: `Offer sent to ${assignment.runnerName || "Runner"}`,
      className: "attention",
    };
  }

  if (assignment?.jobStatus === "accepted") {
    return {
      label: `Accepted by ${assignment.runnerName || "Runner"}`,
      className: "positive",
    };
  }

  if (assignment?.jobStatus === "in_progress") {
    return {
      label: "Runner performing errand",
      className: "positive",
    };
  }

  if (assignment?.jobStatus === "completion_submitted") {
    return {
      label: "Awaiting customer confirmation",
      className: "attention",
    };
  }

  if (assignment?.jobStatus === "completed") {
    return {
      label: "Runner completion recorded",
      className: "positive",
    };
  }

  if (assignment?.jobStatus === "cancelled") {
    return {
      label: "Runner job cancelled",
      className: "negative",
    };
  }

  if (assignment) {
    return {
      label: readable(assignment.jobStatus),
      className: "",
    };
  }

  if (errand.hasLegacyProviderAssignment) {
    return {
      label: "Legacy provider assignment",
      className: "attention",
    };
  }

  if (errand.status === "requested") {
    return {
      label: "Awaiting automatic dispatch",
      className: "attention",
    };
  }

  return {
    label: readable(errand.status),
    className: "",
  };
}

export default function AdminErrandsPage({
  adminName = "SaMi Administrator",
}: Props) {
  const [errands, setErrands] = useState<AdminErrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [error, setError] = useState("");

  const loadErrands = useCallback(async (refresh = false) => {
    if (refresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    setError("");

    try {
      const response = await fetch("/api/admin/errands?status=all", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      const data = (await response.json().catch(() => ({}))) as ErrandsResponse;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      if (!response.ok || !data.ok) {
        throw new Error(
          data.error || "Customer errands could not be loaded.",
        );
      }

      setErrands(
        Array.isArray(data.errands) ? data.errands : [],
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to load customer errands.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadErrands();
  }, [loadErrands]);

  async function logout() {
    if (logoutBusy) return;

    setLogoutBusy(true);
    setError("");

    try {
      const response = await fetch("/api/admin/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));

        throw new Error(data.error || "Admin sign-out failed.");
      }

      window.location.assign("/admin/login");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to sign out.",
      );

      setLogoutBusy(false);
    }
  }

  const awaitingConfirmation = errands.filter(
    (errand) => errand.status === "completion_submitted",
  ).length;

  const disputedErrands = errands.filter(
    (errand) => errand.status === "disputed",
  ).length;

  const customerConfirmed = errands.filter(
    (errand) => errand.status === "completed",
  ).length;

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
            <span className="nav-glyph" aria-hidden="true">
              ⌂
            </span>
            <span>Overview</span>
          </Link>

          <div className="workspace-label">OPERATIONS</div>

          <Link
            className="nav-item current"
            href="/admin/errands"
            aria-current="page"
          >
            <span className="nav-glyph" aria-hidden="true">
              ↗
            </span>
            <span>Errands</span>
          </Link>

          <Link
            className="nav-item"
            href="/admin/runner-applications"
          >
            <span className="nav-glyph" aria-hidden="true">
              ♙
            </span>
            <span>Runner applications</span>
          </Link>

          <div className="workspace-label">ACCOUNT</div>

          <Link className="nav-item" href="/admin/security">
            <span className="nav-glyph" aria-hidden="true">
              ⚙
            </span>
            <span>Security settings</span>
          </Link>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <div className="avatar" aria-hidden="true">
              SA
            </div>

            <div className="sidebar-profile-copy">
              <b>{adminName}</b>
              <small>Administrator</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <Link href="/admin">Admin</Link>
            <span aria-hidden="true">/</span>
            <strong aria-current="page">Errands</strong>
          </nav>

          <div className="topbar-actions">
            <span className="account-pill">
              <i aria-hidden="true" />
              Administrator session
            </span>

            <button
              type="button"
              className="button ghost"
              onClick={logout}
              disabled={logoutBusy}
              aria-busy={logoutBusy}
            >
              {logoutBusy ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">
                ERRAND OPERATIONS
              </div>

              <h1>Customer errands</h1>

              <p>
                Monitor automatic Runner dispatch, active errands,
                customer confirmations and operational exceptions.
                Admin intervention is reserved for issues requiring review.
              </p>
            </div>

            <div className="page-heading-actions">
              <button
                type="button"
                className="button ghost"
                onClick={() => void loadErrands(true)}
                disabled={loading || refreshing}
                aria-busy={refreshing}
              >
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="metrics-grid">
            <section className="metric-card">
              <span>Recent errands</span>
              <strong>{errands.length}</strong>
            </section>

            <section className="metric-card">
              <span>Awaiting customer confirmation</span>
              <strong>{awaitingConfirmation}</strong>
            </section>

            <section className="metric-card">
              <span>Disputed errands</span>
              <strong>{disputedErrands}</strong>
            </section>

            <section className="metric-card">
              <span>Customer-confirmed completions</span>
              <strong>{customerConfirmed}</strong>
            </section>
          </div>

          {error ? (
            <div
              className="alert error"
              role="alert"
              aria-live="assertive"
            >
              {error}
            </div>
          ) : null}

          <div className="view-stack">
            <section
              className="surface-card"
              aria-labelledby="errands-heading"
            >
              <div className="surface-heading">
                <div>
                  <h2 id="errands-heading">Errand queue</h2>

                  <p>
                    Errands are dispatched automatically to eligible
                    Runners. Runners submit completion after payment
                    and customer rating. Customers then confirm completion
                    or raise a dispute.
                  </p>
                </div>

                <span
                  className="soft-count"
                  aria-label={`${errands.length} errands`}
                >
                  {errands.length}
                </span>
              </div>

              {loading ? (
                <div
                  className="empty-state"
                  role="status"
                  aria-live="polite"
                >
                  <span
                    className="mini-spinner"
                    aria-hidden="true"
                  />
                  <p>Loading customer errands…</p>
                </div>
              ) : errands.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon" aria-hidden="true">
                    ↗
                  </div>

                  <h3>No errands in this view</h3>

                  <p>
                    New customer requests will appear here after
                    they are submitted.
                  </p>
                </div>
              ) : (
                <div className="table-scroller">
                  <table className="data-table">
                    <caption className="sr-only">
                      Customer errands and automatic Runner dispatch status
                    </caption>

                    <thead>
                      <tr>
                        <th scope="col">Errand</th>
                        <th scope="col">Customer</th>
                        <th scope="col">Pickup and destination</th>
                        <th scope="col">Fees</th>
                        <th scope="col">Runner</th>
                        <th scope="col">Dispatch status</th>
                      </tr>
                    </thead>

                    <tbody>
                      {errands.map((errand) => {
                        const assignmentLabel =
                          getAssignmentLabel(errand);

                        return (
                          <tr key={errand.id}>
                            <td>
                              <div className="table-title">
                                <b>
                                  {errand.title || "Untitled errand"}
                                </b>

                                <small>{errand.publicCode}</small>
                              </div>

                              <span className="priority-label">
                                {readable(errand.category)}
                              </span>

                              <small className="date-cell">
                                {formatDate(errand.createdAt)}
                              </small>
                            </td>

                            <td>
                              <div>
                                {errand.customer.name || "Customer"}
                              </div>

                              <small>
                                {errand.customer.phone ||
                                  errand.customer.email ||
                                  "No contact"}
                              </small>
                            </td>

                            <td>
                              <div>
                                <b>From:</b>{" "}
                                {errand.pickupLocation || "Not specified"}
                              </div>

                              <small>
                                <b>To:</b>{" "}
                                {errand.destinationLocation ||
                                  "Not specified"}
                              </small>

                              <span className="timeline-state">
                                {serviceLabel(errand.runnerServiceType)}
                              </span>
                            </td>

                            <td>
                              <div className="money-cell">
                                {formatMoney(
                                  errand.serviceFeeAmount,
                                  errand.currency,
                                )}
                              </div>

                              <small>
                                Runner:{" "}
                                {formatMoney(
                                  errand.runnerPayoutAmount,
                                  errand.currency,
                                )}
                              </small>

                              <small>
                                Payment:{" "}
                                {readable(errand.paymentStatus)}
                              </small>
                            </td>

                            <td>
                              <div>
                                <b>
                                  {errand.assignment?.runnerName ||
                                    "Not assigned"}
                                </b>

                                <small className="date-cell">
                                  {errand.assignment?.jobStatus ===
                                  "completed"
                                    ? "Runner job completed"
                                    : errand.assignment?.jobStatus ===
                                      "completion_submitted"
                                      ? "Runner submitted completion"
                                      : errand.assignment?.jobStatus ===
                                        "in_progress"
                                        ? "Runner is performing errand"
                                        : errand.assignment?.jobStatus ===
                                          "accepted"
                                          ? "Runner accepted errand"
                                          : errand.assignment?.runnerId
                                            ? "Runner account linked"
                                            : errand.assignment?.jobStatus ===
                                              "offered"
                                              ? "Offer awaiting response"
                                              : errand.hasLegacyProviderAssignment
                                                ? "Legacy provider assignment"
                                                : "Awaiting Runner offer"}
                                </small>
                              </div>
                            </td>

                            <td>
                              <span
                                className={
                                  "status-badge " +
                                  assignmentLabel.className
                                }
                              >
                                {assignmentLabel.label}
                              </span>

                              {errand.assignment?.offerExpiresAt &&
                              errand.assignment.jobStatus === "offered" ? (
                                <small className="date-cell">
                                  Expires{" "}
                                  {formatDate(
                                    errand.assignment.offerExpiresAt,
                                  )}
                                </small>
                              ) : null}

                              {errand.assignment?.completionSubmittedAt ? (
                                <small className="date-cell">
                                  Runner submitted{" "}
                                  {formatDate(
                                    errand.assignment.completionSubmittedAt,
                                  )}
                                </small>
                              ) : null}

                              {errand.assignment?.jobStatus === "completed" &&
                              errand.assignment.completedAt ? (
                                <small className="date-cell">
                                  Runner completed{" "}
                                  {formatDate(
                                    errand.assignment.completedAt,
                                  )}
                                </small>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <footer className="app-footer">
            <span>SaMi Administration</span>
            <span>Consider it done.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}