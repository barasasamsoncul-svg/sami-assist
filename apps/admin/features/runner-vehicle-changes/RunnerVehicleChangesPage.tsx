
"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import Brand from "@/components/Brand";

type RequestStatus =
  | "pending_review"
  | "changes_required"
  | "approved"
  | "rejected"
  | "cancelled";

type Decision =
  | "approved"
  | "rejected"
  | "changes_required";

type VehicleDocument = {
  id: string;
  runnerId: string;
  vehicleId: string;
  requestId: string;
  documentType: string;
  categoryKey: string | null;
  categoryLabel: string | null;
  requirement: {
    key: string | null;
    title: string | null;
    instructions: string | null;
    required: boolean | null;
    requiresExpiry: boolean | null;
  };
  reviewStatus: string;
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  validUntil: string | null;
  fileUrl: string | null;
  fileAvailable: boolean;
};

type VehicleChangeRequest = {
  id: string;
  runnerId: string;
  vehicleId: string | null;
  status: RequestStatus;
  reviewReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  updatedAt: string;

  vehicle: {
    type: string;
    model: string | null;
    registration: string | null;
    status: string | null;
    isActive: boolean;
  };

  runner: {
    id: string;
    fullName: string | null;
    email: string | null;
    phone: string;
    accountStatus: string;
    verificationStatus: string;
    serviceArea: string | null;
  };

  documents: VehicleDocument[];
};

type QueueResponse = {
  ok: boolean;
  error?: string;
  requests?: VehicleChangeRequest[];
  total?: number;
};

type ActionResponse = {
  ok: boolean;
  error?: string;
  message?: string;
};

type Filter =
  | "open"
  | "all"
  | RequestStatus;

type DocumentDraft = {
  requestId: string;
  documentId: string;
  reason: string;
} | null;

type RequestDraft = {
  requestId: string;
  decision: "rejected" | "changes_required";
  reason: string;
} | null;

const FILTERS: {
  value: Filter;
  label: string;
}[] = [
  { value: "open", label: "Open requests" },
  { value: "pending_review", label: "Pending review" },
  { value: "changes_required", label: "Changes required" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All requests" },
];

function readable(value: string | null | undefined) {
  if (!value) return "Not provided";

  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string | null) {
  if (!value) return "Not available";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Not available";
  }

  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function getStatusClass(status: string) {
  switch (status) {
    case "approved":
      return "status-badge positive";

    case "rejected":
      return "status-badge negative";

    case "pending":
    case "pending_review":
    case "changes_required":
    case "resubmission_required":
      return "status-badge attention";

    case "cancelled":
      return "status-badge neutral";

    default:
      return "status-badge info";
  }
}

function getInitials(name: string | null) {
  if (!name) return "RN";

  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export default function RunnerVehicleChangesPage() {
  const [filter, setFilter] = useState<Filter>("open");
  const [requests, setRequests] = useState<
    VehicleChangeRequest[]
  >([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [logoutBusy, setLogoutBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [documentDraft, setDocumentDraft] =
    useState<DocumentDraft>(null);

  const [requestDraft, setRequestDraft] =
    useState<RequestDraft>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const loadRequests = useCallback(async () => {
    abortRef.current?.abort();

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError("");

    try {
      const response = await fetch(
        `/api/admin/runner-vehicle-changes?status=${encodeURIComponent(filter)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        },
      );

      const data = (await response.json().catch(
        () => ({}),
      )) as QueueResponse;

      if (controller.signal.aborted) return;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      if (!response.ok || !data.ok) {
        throw new Error(
          data.error ||
            "Vehicle replacement requests could not be loaded.",
        );
      }

      setRequests(
        Array.isArray(data.requests)
          ? data.requests
          : [],
      );
    } catch (cause) {
      if (controller.signal.aborted) return;

      if (
        cause instanceof DOMException &&
        cause.name === "AbortError"
      ) {
        return;
      }

      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to load vehicle replacement requests.",
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [filter]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  async function logout() {
    if (logoutBusy) return;

    setLogoutBusy(true);
    setError("");

    try {
      const response = await fetch(
        "/api/admin/auth/logout",
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
        },
      );

      if (!response.ok) {
        const data = await response.json().catch(
          () => ({}),
        );

        throw new Error(
          data.error || "Administrator sign-out failed.",
        );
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

  async function submitDocumentDecision(
    requestId: string,
    documentId: string,
    decision: "approved" | "rejected",
    reason = "",
  ) {
    if (actionBusy) return;

    setActionBusy(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(
        `/api/admin/runner-vehicle-changes/${encodeURIComponent(requestId)}/documents/${encodeURIComponent(documentId)}/review`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            decision,
            reason,
          }),
        },
      );

      const data = (await response.json().catch(
        () => ({}),
      )) as ActionResponse;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      if (!response.ok || !data.ok) {
        throw new Error(
          data.error ||
            "Vehicle document review could not be completed.",
        );
      }

      setDocumentDraft(null);
      setMessage(
        data.message || "Document review completed.",
      );

      await loadRequests();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Vehicle document review failed.",
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function submitRequestDecision(
    requestId: string,
    decision: Decision,
    reason = "",
  ) {
    if (actionBusy) return;

    setActionBusy(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(
        `/api/admin/runner-vehicle-changes/${encodeURIComponent(requestId)}/review`,
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            decision,
            reason,
          }),
        },
      );

      const data = (await response.json().catch(
        () => ({}),
      )) as ActionResponse;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      if (!response.ok || !data.ok) {
        throw new Error(
          data.error ||
            "Vehicle replacement decision could not be completed.",
        );
      }

      setRequestDraft(null);
      setMessage(
        data.message || "Vehicle decision completed.",
      );

      await loadRequests();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Vehicle replacement decision failed.",
      );
    } finally {
      setActionBusy(false);
    }
  }

  const openCount = requests.filter(
    (item) =>
      item.status === "pending_review" ||
      item.status === "changes_required",
  ).length;

  const pendingDocumentCount = requests.reduce(
    (total, item) =>
      total +
      item.documents.filter(
        (document) => document.reviewStatus === "pending",
      ).length,
    0,
  );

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

        <nav
          className="sidebar-nav"
          aria-label="Admin navigation"
        >
          <Link className="nav-item" href="/admin">
            <span className="nav-glyph" aria-hidden="true">
              ⌂
            </span>
            <span>Overview</span>
          </Link>

          <div className="workspace-label">OPERATIONS</div>

          <Link className="nav-item" href="/admin/errands">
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

          <Link
            className="nav-item current"
            href="/admin/runner-vehicle-changes"
            aria-current="page"
          >
            <span className="nav-glyph" aria-hidden="true">
              ◈
            </span>
            <span>Vehicle changes</span>

            {openCount > 0 ? (
              <span className="nav-count">
                {openCount}
              </span>
            ) : null}
          </Link>

          <div className="workspace-label">ACCOUNT</div>

          <Link
            className="nav-item"
            href="/admin/security"
          >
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
              <b>SaMi Administrator</b>
              <small>Admin workspace</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav
            className="breadcrumbs"
            aria-label="Breadcrumb"
          >
            <Link href="/admin">Admin</Link>
            <span aria-hidden="true">/</span>
            <strong aria-current="page">
              Vehicle changes
            </strong>
          </nav>

          <div className="topbar-actions">
            <span className="account-pill">
              <i aria-hidden="true" />
              Admin session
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
                RUNNER MANAGEMENT
              </div>

              <h1>Vehicle changes</h1>

              <p>
                Review replacement vehicles and verify
                their supporting documents before activation.
              </p>
            </div>

            <div className="page-heading-actions">
              <button
                type="button"
                className="button ghost"
                onClick={() => void loadRequests()}
                disabled={loading || actionBusy}
                aria-busy={loading}
              >
                {loading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="view-stack">
            <div className="metrics-grid three">
              <section className="metric-card">
                <div className="metric-label">
                  Requests displayed
                </div>

                <div className="metric-value">
                  {requests.length}
                </div>

                <div className="metric-hint">
                  Current filter results
                </div>
              </section>

              <section className="metric-card">
                <div className="metric-label">
                  Open requests
                </div>

                <div className="metric-value">
                  {openCount}
                </div>

                <div className="metric-hint">
                  Awaiting an Admin decision
                </div>
              </section>

              <section className="metric-card">
                <div className="metric-label">
                  Pending documents
                </div>

                <div className="metric-value">
                  {pendingDocumentCount}
                </div>

                <div className="metric-hint">
                  Documents awaiting verification
                </div>
              </section>
            </div>

            <div className="filter-bar">
              <label
                htmlFor="vehicle-change-filter"
                className="sr-only"
              >
                Filter vehicle replacement requests
              </label>

              <select
                id="vehicle-change-filter"
                value={filter}
                onChange={(event) =>
                  setFilter(event.target.value as Filter)
                }
                aria-busy={loading}
              >
                {FILTERS.map((item) => (
                  <option
                    key={item.value}
                    value={item.value}
                  >
                    {item.label}
                  </option>
                ))}
              </select>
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

            {message ? (
              <div
                className="alert"
                role="status"
                aria-live="polite"
              >
                {message}
              </div>
            ) : null}

            <section
              className="surface-card"
              aria-labelledby="vehicle-queue-heading"
            >
              <div className="surface-heading">
                <div>
                  <h2 id="vehicle-queue-heading">
                    Replacement requests
                  </h2>

                  <p>
                    Runner details, vehicle information,
                    document verification and review decisions.
                  </p>
                </div>

                <span className="soft-count">
                  {requests.length}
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
                  <p>
                    Loading vehicle replacement requests…
                  </p>
                </div>
              ) : requests.length === 0 ? (
                <div className="empty-state">
                  <div
                    className="empty-icon"
                    aria-hidden="true"
                  >
                    ◈
                  </div>

                  <h3>No vehicle requests found</h3>

                  <p>
                    No replacement requests match the
                    selected status filter.
                  </p>
                </div>
              ) : (
                <div className="provider-grid">
                  {requests.map((item) => {
                    const requestIsOpen =
                      item.status === "pending_review" ||
                      item.status === "changes_required";

                    return (
                      <article
                        className="provider-card"
                        key={item.id}
                      >
                        <div className="provider-card-head">
                          <div className="flex min-w-0 items-center gap-3">
                            <div
                              className="provider-avatar"
                              aria-hidden="true"
                            >
                              {getInitials(
                                item.runner.fullName,
                              )}
                            </div>

                            <div className="min-w-0">
                              <h3>
                                {item.runner.fullName ||
                                  "Unnamed Runner"}
                              </h3>

                              <div className="provider-person">
                                {item.runner.phone}
                              </div>
                            </div>
                          </div>

                          <span className={getStatusClass(item.status)}>
                            {readable(item.status)}
                          </span>
                        </div>

                        <div className="provider-info">
                          <div>
                            <b>Runner email:</b>{" "}
                            {item.runner.email || "Not provided"}
                          </div>

                          <div>
                            <b>Service area:</b>{" "}
                            {item.runner.serviceArea ||
                              "Not specified"}
                          </div>

                          <div>
                            <b>Runner account:</b>{" "}
                            {readable(item.runner.accountStatus)}
                          </div>

                          <div>
                            <b>Vehicle:</b>{" "}
                            {readable(item.vehicle.type)}
                          </div>

                          <div>
                            <b>Model:</b>{" "}
                            {item.vehicle.model || "Not provided"}
                          </div>

                          <div>
                            <b>Registration:</b>{" "}
                            {item.vehicle.registration ||
                              "Not provided"}
                          </div>

                          <div>
                            <b>Submitted:</b>{" "}
                            {formatDate(item.submittedAt)}
                          </div>
                        </div>

                        <div className="provider-chip-row">
                          <span className="small-chip">
                            {item.documents.length} document(s)
                          </span>

                          <span className="small-chip">
                            {item.documents.filter(
                              (document) =>
                                document.reviewStatus === "approved",
                            ).length}{" "}
                            approved
                          </span>

                          <span className="small-chip warning-chip">
                            {item.documents.filter(
                              (document) =>
                                document.reviewStatus === "pending",
                            ).length}{" "}
                            pending
                          </span>
                        </div>

                        <div className="border-t border-slate-100 pt-3">
                          <div className="surface-heading compact">
                            <div>
                              <h2>Vehicle documents</h2>
                              <p>
                                Verify each submitted document.
                              </p>
                            </div>
                          </div>

                          {item.documents.length === 0 ? (
                            <div className="alert alert-neutral">
                              <span aria-hidden="true">!</span>
                              <p>
                                No documents have been attached
                                to this replacement request.
                              </p>
                            </div>
                          ) : (
                            <div className="grid gap-3">
                              {item.documents.map((document) => {
                                const pending =
                                  document.reviewStatus === "pending";

                                const rejecting =
                                  documentDraft?.documentId ===
                                    document.id &&
                                  documentDraft.requestId === item.id;

                                return (
                                  <div
                                    className="rounded-lg border border-slate-100 bg-slate-50 p-3"
                                    key={document.id}
                                  >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <b className="block text-xs text-slate-800">
                                          {document.requirement.title ||
                                            readable(document.documentType)}
                                        </b>

                                        <span className="mt-1 block text-[10px] text-slate-500">
                                          {document.categoryLabel ||
                                            readable(document.categoryKey)}
                                          {document.requirement.required
                                            ? " · Required"
                                            : " · Optional"}
                                        </span>
                                      </div>

                                      <span
                                        className={getStatusClass(
                                          document.reviewStatus,
                                        )}
                                      >
                                        {readable(
                                          document.reviewStatus,
                                        )}
                                      </span>
                                    </div>

                                    {document.requirement.instructions ? (
                                      <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
                                        {document.requirement.instructions}
                                      </p>
                                    ) : null}

                                    <div className="mt-2 grid gap-1 text-[10px] text-slate-600">
                                      <span>
                                        Submitted:{" "}
                                        {formatDate(document.submittedAt)}
                                      </span>

                                      <span>
                                        Expiry:{" "}
                                        {document.validUntil || "Not recorded"}
                                      </span>
                                    </div>

                                    <div className="mt-3 flex flex-wrap items-center gap-3">
                                      {document.fileUrl ? (
                                        <a
                                          className="inline-link"
                                          href={document.fileUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                        >
                                          View document{" "}
                                          <span aria-hidden="true">↗</span>
                                        </a>
                                      ) : (
                                        <span className="text-[10px] text-slate-400">
                                          Document file unavailable
                                        </span>
                                      )}

                                      {pending && requestIsOpen ? (
                                        <>
                                          <button
                                            type="button"
                                            className="text-action"
                                            disabled={actionBusy}
                                            onClick={() =>
                                              void submitDocumentDecision(
                                                item.id,
                                                document.id,
                                                "approved",
                                              )
                                            }
                                          >
                                            Approve
                                          </button>

                                          <button
                                            type="button"
                                            className="text-action"
                                            disabled={actionBusy}
                                            onClick={() =>
                                              setDocumentDraft(
                                                rejecting
                                                  ? null
                                                  : {
                                                      requestId: item.id,
                                                      documentId: document.id,
                                                      reason: "",
                                                    },
                                              )
                                            }
                                          >
                                            Reject
                                          </button>
                                        </>
                                      ) : null}
                                    </div>

                                    {document.rejectionReason ? (
                                      <div className="mt-2 rounded-md border border-rose-100 bg-rose-50 p-2 text-[10px] text-rose-800">
                                        <b>Review reason:</b>{" "}
                                        {document.rejectionReason}
                                      </div>
                                    ) : null}

                                    {rejecting ? (
                                      <div className="mt-3 grid gap-2">
                                        <label
                                          className="text-[10px] font-semibold text-slate-700"
                                          htmlFor={`document-reason-${document.id}`}
                                        >
                                          Reason for rejection
                                        </label>

                                        <textarea
                                          id={`document-reason-${document.id}`}
                                          rows={3}
                                          maxLength={1000}
                                          value={documentDraft.reason}
                                          onChange={(event) =>
                                            setDocumentDraft({
                                              requestId: item.id,
                                              documentId: document.id,
                                              reason: event.target.value,
                                            })
                                          }
                                          placeholder="Explain what is wrong with this document…"
                                          className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-200"
                                        />

                                        <div className="flex flex-wrap gap-2">
                                          <button
                                            type="button"
                                            className="button danger"
                                            disabled={
                                              actionBusy ||
                                              documentDraft.reason.trim().length < 10
                                            }
                                            onClick={() =>
                                              void submitDocumentDecision(
                                                item.id,
                                                document.id,
                                                "rejected",
                                                documentDraft.reason.trim(),
                                              )
                                            }
                                          >
                                            {actionBusy
                                              ? "Saving…"
                                              : "Confirm rejection"}
                                          </button>

                                          <button
                                            type="button"
                                            className="button ghost"
                                            disabled={actionBusy}
                                            onClick={() =>
                                              setDocumentDraft(null)
                                            }
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {item.reviewReason ? (
                          <div className="alert alert-neutral mt-3">
                            <span aria-hidden="true">i</span>
                            <p>
                              Previous review reason:{" "}
                              {item.reviewReason}
                            </p>
                          </div>
                        ) : null}

                        {requestIsOpen ? (
                          <div className="provider-card-bottom">
                            <div>
                              <b>Replacement decision</b>
                              <small>
                                Approve only after verifying the required
                                documents.
                              </small>
                            </div>

                            <button
                              type="button"
                              className="button"
                              disabled={actionBusy}
                              onClick={() =>
                                void submitRequestDecision(
                                  item.id,
                                  "approved",
                                )
                              }
                            >
                              {actionBusy
                                ? "Processing…"
                                : "Approve vehicle"}
                            </button>
                          </div>
                        ) : (
                          <div className="provider-card-bottom">
                            <div>
                              <b>Review completed</b>
                              <small>
                                {formatDate(item.reviewedAt)}
                              </small>
                            </div>
                          </div>
                        )}

                        {requestIsOpen ? (
                          <div className="flex flex-wrap gap-3 pt-2">
                            <button
                              type="button"
                              className="text-action"
                              disabled={actionBusy}
                              onClick={() =>
                                setRequestDraft(
                                  requestDraft?.requestId === item.id &&
                                    requestDraft.decision === "changes_required"
                                    ? null
                                    : {
                                        requestId: item.id,
                                        decision: "changes_required",
                                        reason: "",
                                      },
                                )
                              }
                            >
                              Request changes
                            </button>

                            <button
                              type="button"
                              className="text-action"
                              disabled={actionBusy}
                              onClick={() =>
                                setRequestDraft(
                                  requestDraft?.requestId === item.id &&
                                    requestDraft.decision === "rejected"
                                    ? null
                                    : {
                                        requestId: item.id,
                                        decision: "rejected",
                                        reason: "",
                                      },
                                )
                              }
                            >
                              Reject replacement
                            </button>
                          </div>
                        ) : null}

                        {requestDraft?.requestId === item.id ? (
                          <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <label
                              className="text-xs font-semibold text-slate-700"
                              htmlFor={`request-reason-${item.id}`}
                            >
                              {requestDraft.decision === "rejected"
                                ? "Reason for rejecting vehicle replacement"
                                : "Changes required from Runner"}
                            </label>

                            <textarea
                              id={`request-reason-${item.id}`}
                              rows={3}
                              maxLength={1000}
                              value={requestDraft.reason}
                              onChange={(event) =>
                                setRequestDraft({
                                  ...requestDraft,
                                  reason: event.target.value,
                                })
                              }
                              placeholder="Provide a clear explanation for the Runner…"
                              className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-200"
                            />

                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                className={
                                  requestDraft.decision === "rejected"
                                    ? "button danger"
                                    : "button secondary"
                                }
                                disabled={
                                  actionBusy ||
                                  requestDraft.reason.trim().length < 10
                                }
                                onClick={() =>
                                  void submitRequestDecision(
                                    item.id,
                                    requestDraft.decision,
                                    requestDraft.reason.trim(),
                                  )
                                }
                              >
                                {actionBusy
                                  ? "Saving…"
                                  : requestDraft.decision === "rejected"
                                    ? "Confirm rejection"
                                    : "Send changes required"}
                              </button>

                              <button
                                type="button"
                                className="button ghost"
                                disabled={actionBusy}
                                onClick={() => setRequestDraft(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <footer className="app-footer">
            <span>SaMi Administration</span>
            <span>Vehicle management</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
