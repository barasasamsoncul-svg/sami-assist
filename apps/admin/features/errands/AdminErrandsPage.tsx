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
  runnerJobId: string;
  customerRatingScore: number | null;
  customerRatingReason: string | null;
  customerRatingCreatedAt: string | null;
  customerReputationDelta: number | null;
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
    reputationScore: number | null;
    cancellationDelta: number | null;
  };
  assignment: ErrandAssignment;
};

type PaymentReview = {
  attemptId: string;
  errandId: string;
  publicCode: string;
  customerName: string;
  customerPhone: string | null;
  amount: number;
  currency: string;
  status: string;
  description: string | null;
  createdAt: string;
  checkoutRequestId: string | null;
  statusCheckCount: number;
};

type ErrandsResponse = {
  ok?: boolean;
  error?: string;
  errands?: AdminErrand[];
  paymentReviews?: PaymentReview[];
  runnerError?: string | null;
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

  // Runner completion directly completes the Customer errand in this workflow.
  if (errand.status === "completed") {
    return {
      label: "Completed by Runner",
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
      label: "Legacy completion reviews",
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
  const [paymentReviews, setPaymentReviews] = useState<PaymentReview[]>([]);
  const [reviewInputs, setReviewInputs] = useState<Record<string, { receipt: string; amount: string; note: string }>>({});
  const [reviewBusy, setReviewBusy] = useState("");
  const [reviewMessage, setReviewMessage] = useState("");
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
      setError(data.runnerError || "");
      const reviews = Array.isArray(data.paymentReviews) ? data.paymentReviews : [];
      setPaymentReviews(reviews);
      setReviewInputs((current) => {
        const next = { ...current };
        for (const item of reviews) {
          next[item.attemptId] ??= {
            receipt: "",
            amount: String(item.amount),
            note: "",
          };
        }
        return next;
      });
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

  function updateReviewInput(attemptId: string, field: "receipt" | "amount" | "note", value: string) {
    setReviewInputs((current) => ({
      ...current,
      [attemptId]: {
        receipt: current[attemptId]?.receipt ?? "",
        amount: current[attemptId]?.amount ?? "",
        note: current[attemptId]?.note ?? "",
        [field]: value,
      },
    }));
  }

  async function reconcilePayment(item: PaymentReview, decision: "verified_success" | "verified_failed") {
    if (reviewBusy) return;
    const values = reviewInputs[item.attemptId] ?? { receipt: "", amount: String(item.amount), note: "" };
    if (values.note.trim().length < 10) {
      setReviewMessage("Add a clear reconciliation note (at least 10 characters).");
      return;
    }
    if (decision === "verified_success" && (!values.receipt.trim() || Number(values.amount) !== item.amount)) {
      setReviewMessage("Enter the exact M-PESA receipt and amount shown on the Safaricom statement.");
      return;
    }

    setReviewBusy(item.attemptId);
    setReviewMessage("");
    try {
      const response = await fetch("/api/admin/payments/mpesa/reconcile", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paymentAttemptId: item.attemptId,
          decision,
          receipt: values.receipt.trim(),
          amount: Number(values.amount),
          note: values.note.trim(),
        }),
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      if (!response.ok || !data.ok) throw new Error(data.error || "Payment reconciliation could not be saved.");
      setReviewMessage(data.message || "Payment reconciliation recorded.");
      await loadErrands(true);
    } catch (cause) {
      setReviewMessage(cause instanceof Error ? cause.message : "Payment reconciliation failed.");
    } finally {
      setReviewBusy("");
    }
  }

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
                Runner completion and operational exceptions.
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
              <span>Runner-completed errands</span>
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
            <section className="surface-card" aria-labelledby="payment-review-heading">
              <div className="surface-heading">
                <div>
                  <h2 id="payment-review-heading">M-PESA payments requiring reconciliation</h2>
                  <p>Do not approve a payment from a Customer screenshot alone. Compare the receipt and exact amount with Safaricom or the business statement before recording a result.</p>
                </div>
                <span className="soft-count" aria-label={`${paymentReviews.length} payments requiring review`}>{paymentReviews.length}</span>
              </div>
              {reviewMessage ? <div className="alert" role="status" aria-live="polite">{reviewMessage}</div> : null}
              {paymentReviews.length === 0 ? (
                <div className="empty-state"><h3>No unresolved STK attempts</h3><p>Attempts with an unknown Safaricom result will appear here once automatic reconciliation needs manual verification.</p></div>
              ) : (
                <div style={{ display: "grid", gap: 18 }}>
                  {paymentReviews.map((item) => {
                    const values = reviewInputs[item.attemptId] ?? { receipt: "", amount: String(item.amount), note: "" };
                    return (
                      <article key={item.attemptId} style={{ border: "1px solid var(--border, #d9deea)", borderRadius: 14, padding: 16, display: "grid", gap: 10 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 12 }}>
                          <div>
                            <strong>{item.publicCode} · {item.customerName}</strong>
                            <div style={{ color: "var(--muted, #667085)", fontSize: 13 }}>{item.customerPhone || "No phone"} · {formatDate(item.createdAt)}</div>
                          </div>
                          <span className="status-badge attention">{readable(item.status)} · {formatMoney(item.amount, item.currency)}</span>
                        </div>
                        <div style={{ fontSize: 13, color: "var(--muted, #667085)" }}>
                          {item.description || "Safaricom result has not reached SaMi."}
                          {item.checkoutRequestId ? <div>Checkout: {item.checkoutRequestId}</div> : null}
                          <div>Automatic status checks: {item.statusCheckCount}</div>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                          <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                            Safaricom receipt
                            <input value={values.receipt} onChange={(event) => updateReviewInput(item.attemptId, "receipt", event.target.value.toUpperCase())} placeholder="e.g. QWE123ABC" style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid var(--border, #d9deea)", minWidth: 0 }} />
                          </label>
                          <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                            Verified amount (KES)
                            <input type="number" min="1" step="1" value={values.amount} onChange={(event) => updateReviewInput(item.attemptId, "amount", event.target.value)} style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid var(--border, #d9deea)", minWidth: 0 }} />
                          </label>
                          <label style={{ display: "grid", gap: 5, fontSize: 13, gridColumn: "1 / -1" }}>
                            Operations reconciliation note
                            <textarea rows={2} value={values.note} onChange={(event) => updateReviewInput(item.attemptId, "note", event.target.value)} placeholder="Record the statement or Safaricom verification source." style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid var(--border, #d9deea)", resize: "vertical" }} />
                          </label>
                        </div>
                        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                          <button type="button" className="button primary" disabled={Boolean(reviewBusy)} onClick={() => void reconcilePayment(item, "verified_success")}>
                            {reviewBusy === item.attemptId ? "Saving…" : "Verified paid"}
                          </button>
                          <button type="button" className="button ghost" disabled={Boolean(reviewBusy)} onClick={() => void reconcilePayment(item, "verified_failed")}>
                            Verified failed
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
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
                              <small className="date-cell">
                                Reputation: {errand.customer.reputationScore === null
                                  ? "Unavailable"
                                  : `${errand.customer.reputationScore.toFixed(2)} / 5.00`}
                              </small>
                              {errand.customer.cancellationDelta !== null ? (
                                <small className="date-cell">
                                  Cancellation adjustment: {errand.customer.cancellationDelta > 0 ? "+" : ""}{errand.customer.cancellationDelta.toFixed(2)} reputation
                                </small>
                              ) : null}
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
                                {errand.assignment?.customerRatingScore !== null &&
                                errand.assignment?.customerRatingScore !== undefined ? (
                                  <small className="date-cell">
                                    Customer rating: {errand.assignment.customerRatingScore}/5
                                    {errand.assignment.customerReputationDelta !== null &&
                                    errand.assignment.customerReputationDelta !== undefined
                                      ? ` · ${errand.assignment.customerReputationDelta > 0 ? "+" : ""}${errand.assignment.customerReputationDelta.toFixed(2)} reputation`
                                      : ""}
                                    {errand.assignment.customerRatingReason
                                      ? ` · ${errand.assignment.customerRatingReason}`
                                      : ""}
                                  </small>
                                ) : null}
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