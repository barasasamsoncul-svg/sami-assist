"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Brand from "@/components/Brand";

type RatingReason = {
  id: string;
  label: string;
  is_active: boolean;
  sort_order: number;
};

type ApiResponse = {
  ok: boolean;
  error?: string;
  reasons?: RatingReason[];
};

type CustomerReputationPolicy = {
  ratingDeltas: Record<1 | 2 | 3 | 4 | 5, number>;
  cancellationDelta: number;
};

type PolicyResponse = {
  ok: boolean;
  error?: string;
  storageReady?: boolean;
  policy?: CustomerReputationPolicy;
};

const fieldStyle = {
  width: "100%",
  minHeight: 42,
  padding: "9px 12px",
  border: "1px solid #CBD5E1",
  borderRadius: 9,
  background: "#FFFFFF",
  color: "#142B3A",
};

export default function CustomerRatingReasonsPage() {
  const [reasons, setReasons] = useState<RatingReason[]>([]);
  const [drafts, setDrafts] = useState<
    Record<string, { label: string; sortOrder: string }>
  >({});
  const [newLabel, setNewLabel] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [policy, setPolicy] = useState<CustomerReputationPolicy>({
    ratingDeltas: { 1: -0.02, 2: -0.01, 3: 0, 4: 0.01, 5: 0.02 },
    cancellationDelta: -0.01,
  });
  const [policyStorageReady, setPolicyStorageReady] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);

  const loadReasons = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(
        "/api/admin/runner-customer-rating-reasons",
        {
          credentials: "same-origin",
          cache: "no-store",
        },
      );

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = (await response.json()) as ApiResponse;

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not load rating reasons.");
      }

      const policyResponse = await fetch("/api/admin/customer-reputation-policy", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (policyResponse.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const policyData = (await policyResponse.json()) as PolicyResponse;
      if (!policyResponse.ok || !policyData.ok || !policyData.policy) {
        throw new Error(policyData.error || "Customer reputation policy could not be loaded.");
      }
      setPolicy(policyData.policy);
      setPolicyStorageReady(Boolean(policyData.storageReady));

      const list = Array.isArray(data.reasons)
        ? [...data.reasons]
        : [];

      setReasons(list);
      setDrafts(
        Object.fromEntries(
          list.map((item) => [
            item.id,
            {
              label: item.label,
              sortOrder: String(item.sort_order),
            },
          ]),
        ),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Rating reasons could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReasons();
  }, [loadReasons]);

  async function updateReason(
    reason: RatingReason,
    changes: Record<string, unknown>,
  ) {
    setBusyId(reason.id);
    setError("");
    setNotice("");

    try {
      const response = await fetch(
        `/api/admin/runner-customer-rating-reasons/${reason.id}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(changes),
        },
      );

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = await response.json();

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not update reason.");
      }

      setNotice("Rating reason updated successfully.");
      await loadReasons();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not update rating reason.",
      );
    } finally {
      setBusyId("");
    }
  }

  async function savePolicy() {
    if (!policyStorageReady) {
      setError("Apply the Runner database migration before saving Customer reputation policy.");
      return;
    }

    setPolicySaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/customer-reputation-policy", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policy),
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ok || !data.policy) {
        throw new Error(data.error || "Customer reputation policy could not be saved.");
      }
      setPolicy(data.policy);
      setNotice("Customer reputation policy saved. Existing scores and ledger entries were not changed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Customer reputation policy could not be saved.");
    } finally {
      setPolicySaving(false);
    }
  }

  async function createReason() {
    const label = newLabel.trim();

    if (label.length < 2 || label.length > 100) {
      setError("Enter a reason between 2 and 100 characters.");
      return;
    }

    setCreating(true);
    setError("");
    setNotice("");

    try {
      const nextOrder =
        Math.max(0, ...reasons.map((item) => item.sort_order)) + 10;

      const response = await fetch(
        "/api/admin/runner-customer-rating-reasons",
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label,
            sortOrder: nextOrder,
          }),
        },
      );

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = await response.json();

      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Could not create reason.");
      }

      setNewLabel("");
      setNotice("New rating reason added.");
      await loadReasons();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not add rating reason.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function logout() {
    const response = await fetch("/api/admin/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });

    if (response.ok) {
      window.location.assign("/admin/login");
    } else {
      setError("Administrator sign-out could not be completed.");
    }
  }

  const activeCount = reasons.filter(
    (item) => item.is_active,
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
            <Link className="nav-item" href="/admin/transport-pricing">
            <span className="nav-glyph">₤</span>
            Transport pricing
          </Link>
          <Link
            className="nav-item current"
            href="/admin/customer-rating-reasons"
            aria-current="page"
          >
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
          <nav className="breadcrumbs">
            <Link href="/admin">Admin</Link>
            <span>/</span>
            <strong>Customer rating reasons</strong>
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
              <div className="section-kicker">
                CUSTOMER EXPERIENCE
              </div>

              <h1>Rating reasons</h1>

              <p>
                Manage the reasons Runners can select when giving a
                Customer one- or two-star rating (below 3 stars).
              </p>
            </div>

            <div className="page-heading-actions">
              <button
                type="button"
                className="button ghost"
                onClick={() => void loadReasons()}
                disabled={loading}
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
                <div className="metric-label">Total reasons</div>
                <div className="metric-value">{reasons.length}</div>
              </section>

              <section className="metric-card">
                <div className="metric-label">Active reasons</div>
                <div className="metric-value">{activeCount}</div>
              </section>

              <section className="metric-card">
                <div className="metric-label">Inactive reasons</div>
                <div className="metric-value">
                  {reasons.length - activeCount}
                </div>
              </section>
            </div>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Customer reputation policy</h2>
                  <p>Set how Runner star ratings and Customer-initiated cancellations change the Customer's score. New Customers start at 5.00/5.00. A cancellation only reduces reputation after a Runner has accepted the errand; cancellations while searching or awaiting acceptance carry no deduction.</p>
                </div>
              </div>

              {!policyStorageReady ? (
                <div className="alert error" role="status">
                  Policy storage is not installed on the Runner database yet. The defaults below remain active; apply the pending Runner migration before attempting to save changes.
                </div>
              ) : null}

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
                {[1, 2, 3, 4, 5].map((score) => (
                  <label key={score} style={{ display: "grid", gap: 6, color: "#142B3A", fontSize: 13, fontWeight: 700 }}>
                    {score}-star rating
                    <input
                      type="number"
                      min={-5}
                      max={5}
                      step={0.01}
                      value={policy.ratingDeltas[score as 1 | 2 | 3 | 4 | 5]}
                      disabled={!policyStorageReady || policySaving}
                      onChange={(event) => setPolicy((current) => ({
                        ...current,
                        ratingDeltas: {
                          ...current.ratingDeltas,
                          [score]: event.target.value === "" ? 0 : Number(event.target.value),
                        },
                      }))}
                      style={fieldStyle}
                    />
                    <small style={{ color: "#64748B", fontWeight: 400 }}>
                      {score === 3 ? "Must remain neutral" : score < 3 ? "Cannot increase the score" : "Cannot decrease the score"}
                    </small>
                  </label>
                ))}
                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontSize: 13, fontWeight: 700 }}>
                  Customer cancellation
                  <input
                    type="number"
                    min={-5}
                    max={0}
                    step={0.01}
                    value={policy.cancellationDelta}
                    disabled={!policyStorageReady || policySaving}
                    onChange={(event) => setPolicy((current) => ({
                      ...current,
                      cancellationDelta: event.target.value === "" ? 0 : Number(event.target.value),
                    }))}
                    style={fieldStyle}
                  />
                  <small style={{ color: "#64748B", fontWeight: 400 }}>Must be zero or a deduction. Applies only after Runner acceptance.</small>
                </label>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
                <button type="button" className="button" onClick={() => void savePolicy()} disabled={!policyStorageReady || policySaving}>
                  {policySaving ? "Saving policy…" : "Save reputation policy"}
                </button>
              </div>
              <p style={{ color: "#64748B", fontSize: 12, marginTop: 12 }}>
                Changes apply to future ratings and cancellations only. Historical reputation adjustments are not recalculated.
              </p>
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Add a reason</h2>
                  <p>
                    New reasons become available to Runners once saved.
                  </p>
                </div>
              </div>

              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void createReason();
                }}
                style={{
                  display: "flex",
                  gap: 12,
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <input
                  value={newLabel}
                  onChange={(event) => setNewLabel(event.target.value)}
                  maxLength={100}
                  placeholder="Enter a new rating reason"
                  aria-label="New rating reason"
                  style={{ ...fieldStyle, flex: "1 1 260px" }}
                />

                <button
                  className="button"
                  type="submit"
                  disabled={creating || !newLabel.trim()}
                >
                  {creating ? "Adding…" : "Add reason"}
                </button>
              </form>
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Existing reasons</h2>
                  <p>
                    Edit labels, change display order or deactivate
                    reasons without deleting their history.
                  </p>
                </div>
              </div>

              {loading ? (
                <p className="muted">Loading rating reasons…</p>
              ) : reasons.length === 0 ? (
                <p className="muted">
                  No rating reasons have been created yet.
                </p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr>
                        <th align="left">Reason</th>
                        <th align="left">Display order</th>
                        <th align="left">Status</th>
                        <th align="right">Actions</th>
                      </tr>
                    </thead>

                    <tbody>
                      {reasons.map((reason) => {
                        const draft = drafts[reason.id];

                        return (
                          <tr key={reason.id}>
                            <td style={{ padding: "12px 8px" }}>
                              <input
                                value={draft?.label ?? reason.label}
                                maxLength={100}
                                aria-label={`Reason label ${reason.label}`}
                                onChange={(event) =>
                                  setDrafts((current) => ({
                                    ...current,
                                    [reason.id]: {
                                      ...current[reason.id],
                                      label: event.target.value,
                                    },
                                  }))
                                }
                                style={fieldStyle}
                              />
                            </td>

                            <td style={{ padding: "12px 8px", width: 130 }}>
                              <input
                                type="number"
                                value={draft?.sortOrder ?? String(reason.sort_order)}
                                aria-label={`Display order for ${reason.label}`}
                                onChange={(event) =>
                                  setDrafts((current) => ({
                                    ...current,
                                    [reason.id]: {
                                      ...current[reason.id],
                                      sortOrder: event.target.value,
                                    },
                                  }))
                                }
                                style={fieldStyle}
                              />
                            </td>

                            <td style={{ padding: "12px 8px" }}>
                              <span
                                className={
                                  reason.is_active
                                    ? "status-badge positive"
                                    : "status-badge neutral"
                                }
                              >
                                {reason.is_active ? "Active" : "Inactive"}
                              </span>
                            </td>

                            <td
                              style={{
                                padding: "12px 8px",
                                textAlign: "right",
                                whiteSpace: "nowrap",
                              }}
                            >
                              <button
                                type="button"
                                className="button small"
                                disabled={busyId === reason.id}
                                onClick={() => {
                                  const order = Number(draft?.sortOrder);

                                  if (
                                    !draft?.label.trim() ||
                                    !Number.isInteger(order)
                                  ) {
                                    setError("Enter a valid reason and display order.");
                                    return;
                                  }

                                  void updateReason(reason, {
                                    label: draft.label.trim(),
                                    sortOrder: order,
                                  });
                                }}
                              >
                                Save
                              </button>

                              {" "}

                              <button
                                type="button"
                                className="button small ghost"
                                disabled={busyId === reason.id}
                                onClick={() =>
                                  void updateReason(reason, {
                                    isActive: !reason.is_active,
                                  })
                                }
                              >
                                {reason.is_active ? "Deactivate" : "Activate"}
                              </button>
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
            <span>Customer experience management</span>
          </footer>
        </main>
      </div>
    </div>
  );
}