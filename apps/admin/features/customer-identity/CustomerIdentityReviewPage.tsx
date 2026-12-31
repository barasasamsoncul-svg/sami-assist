"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import Brand from "@/components/Brand";

type StatusFilter = "pending" | "approved" | "rejected" | "resubmission_required" | "all";
type Decision = "approved" | "rejected" | "resubmission_required";

type IdentitySubmission = {
  id: string;
  customerId: string;
  fullName: string;
  email: string;
  phone: string | null;
  identityType: string;
  status: string;
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
};

type SubmissionDetail = IdentitySubmission & {
  frontImageUrl: string;
  backImageUrl: string | null;
  imageUrlExpiresInSeconds: number;
};

type ListResponse = {
  ok?: boolean;
  error?: string;
  submissions?: IdentitySubmission[];
};

type DetailResponse = {
  ok?: boolean;
  error?: string;
  submission?: SubmissionDetail;
};

type ReviewResponse = {
  ok?: boolean;
  error?: string;
  message?: string;
};

const FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "pending", label: "Awaiting review" },
  { value: "approved", label: "Verified" },
  { value: "rejected", label: "Rejected" },
  { value: "resubmission_required", label: "Resubmission required" },
  { value: "all", label: "All submissions" },
];

function readable(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string | null | undefined) {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function statusClass(status: string) {
  if (status === "approved") return "bg-green-50 text-green-800 border-green-200";
  if (status === "pending") return "bg-blue-50 text-blue-800 border-blue-200";
  if (status === "rejected") return "bg-red-50 text-red-800 border-red-200";
  return "bg-amber-50 text-amber-900 border-amber-200";
}

export default function CustomerIdentityReviewPage() {
  const [filter, setFilter] = useState<StatusFilter>("pending");
  const [submissions, setSubmissions] = useState<IdentitySubmission[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  const [decision, setDecision] = useState<Decision>("approved");
  const [reason, setReason] = useState("");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const loadSubmissions = useCallback(async () => {
    setLoadingList(true);
    setError("");
    try {
      const response = await fetch(
        "/api/admin/customer-identity?status=" + encodeURIComponent(filter) + "&limit=100",
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      const data = (await response.json().catch(() => ({}))) as ListResponse;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      if (!response.ok || !data.ok || !Array.isArray(data.submissions)) {
        throw new Error(data.error || "Customer identity submissions could not be loaded.");
      }

      setSubmissions(data.submissions);
      setSelectedId((current) => {
        if (current && data.submissions?.some((item) => item.id === current)) return current;
        return data.submissions?.[0]?.id || "";
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load identity submissions.");
    } finally {
      setLoadingList(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions, refreshTick]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }

    let active = true;
    setLoadingDetail(true);
    setDetail(null);
    setError("");

    async function loadDetail() {
      try {
        const response = await fetch(
          "/api/admin/customer-identity/" + encodeURIComponent(selectedId),
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        const data = (await response.json().catch(() => ({}))) as DetailResponse;

        if (response.status === 401) {
          window.location.assign("/admin/login");
          return;
        }
        if (!response.ok || !data.ok || !data.submission) {
          throw new Error(data.error || "Identity documents could not be opened.");
        }
        if (active) setDetail(data.submission);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load identity documents.");
      } finally {
        if (active) setLoadingDetail(false);
      }
    }

    void loadDetail();
    return () => {
      active = false;
    };
  }, [selectedId, refreshTick]);

  async function submitDecision() {
    if (!detail || reviewing) return;
    const cleanReason = reason.trim();
    if (decision !== "approved" && cleanReason.length < 10) {
      setError("Provide a clear reason of at least 10 characters.");
      return;
    }

    const confirmation = decision === "approved"
      ? "Approve this identity and mark the Customer as verified?"
      : decision === "rejected"
        ? "Reject this identity submission? The Customer will be allowed to submit corrected documents."
        : "Request replacement identity documents from this Customer?";

    if (!window.confirm(confirmation)) return;

    setReviewing(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(
        "/api/admin/customer-identity/" + encodeURIComponent(detail.id),
        {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            reason: decision === "approved" ? "" : cleanReason,
          }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as ReviewResponse;

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "The identity review could not be saved.");
      }

      setMessage(data.message || "Identity review saved.");
      setReason("");
      await loadSubmissions();
      setSelectedId("");
      setDetail(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The identity review could not be saved.");
    } finally {
      setReviewing(false);
    }
  }

  async function logout() {
    try {
      const response = await fetch("/api/admin/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Admin logout failed.");
      window.location.assign("/admin/login");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign out.");
    }
  }

  const pendingCount = submissions.filter((item) => item.status === "pending").length;
  const reasonRequired = decision !== "approved";

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">Skip to main content</a>

      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <Brand />
          <div className="product-tag">ADMIN WORKSPACE</div>
        </div>

        <div className="workspace-label">WORKSPACE</div>
        <nav className="sidebar-nav" aria-label="Admin navigation">
          <Link className="nav-item" href="/admin">
            <span className="nav-glyph" aria-hidden="true">⌂</span>
            <span>Overview</span>
          </Link>
          <div className="workspace-label">OPERATIONS</div>
          <Link className="nav-item" href="/admin/errands">
            <span className="nav-glyph" aria-hidden="true">↗</span>
            <span>Errands</span>
          </Link>
          <Link className="nav-item" href="/admin/runner-applications">
            <span className="nav-glyph" aria-hidden="true">♙</span>
            <span>Runner applications</span>
          </Link>
          <Link className="nav-item current" href="/admin/customer-identity" aria-current="page">
            <span className="nav-glyph" aria-hidden="true">▣</span>
            <span>Customer identity</span>
          </Link>
          <Link className="nav-item" href="/admin/runner-vehicle-changes">
            <span className="nav-glyph" aria-hidden="true">◈</span>
            <span>Vehicle changes</span>
          </Link>
          <Link className="nav-item" href="/admin/reputation">
            <span className="nav-glyph" aria-hidden="true">!</span>
            <span>Reputation and deductions</span>
          </Link>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <div className="avatar" aria-hidden="true">SA</div>
            <div className="sidebar-profile-copy">
              <b>SaMi Administrator</b>
              <small>Identity review workspace</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <Link href="/admin">Admin</Link>
            <span aria-hidden="true">/</span>
            <strong aria-current="page">Customer identity</strong>
          </nav>
          <div className="topbar-actions">
            <span className="account-pill"><i aria-hidden="true" />Admin session</span>
            <button type="button" className="button ghost" onClick={logout}>Sign out</button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">CUSTOMER MANAGEMENT</div>
              <h1>Customer identity verification</h1>
              <p>Review National ID and Passport submissions before marking a Customer as verified.</p>
            </div>
            <button
              type="button"
              className="button ghost"
              onClick={() => setRefreshTick((current) => current + 1)}
              disabled={loadingList || loadingDetail}
            >
              Refresh
            </button>
          </div>

          <div className="view-stack">
            {message ? <div className="alert" role="status" aria-live="polite">{message}</div> : null}
            {error ? <div className="alert error" role="alert" aria-live="assertive">{error}</div> : null}

            <div className="filter-bar">
              <label htmlFor="customer-identity-filter" className="sr-only">Filter submissions by status</label>
              <select
                id="customer-identity-filter"
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value as StatusFilter);
                  setDetail(null);
                  setSelectedId("");
                  setMessage("");
                }}
                aria-busy={loadingList}
              >
                {FILTERS.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
              <span className="soft-count">{submissions.length} shown{filter === "pending" ? " · " + pendingCount + " pending" : ""}</span>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(300px,0.85fr)_minmax(480px,1.5fr)]">
              <section className="surface-card min-w-0" aria-labelledby="identity-queue-heading">
                <div className="surface-heading">
                  <div>
                    <h2 id="identity-queue-heading">Submission queue</h2>
                    <p>Select a Customer submission to inspect the documents.</p>
                  </div>
                  <span className="soft-count">{submissions.length}</span>
                </div>

                {loadingList ? (
                  <div className="empty-state"><span className="mini-spinner" aria-hidden="true" /><p>Loading submissions…</p></div>
                ) : submissions.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-icon" aria-hidden="true">▣</div>
                    <h3>No submissions found</h3>
                    <p>There are no Customer identity submissions in this status.</p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {submissions.map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => {
                          setSelectedId(item.id);
                          setMessage("");
                          setError("");
                          setReason("");
                        }}
                        className={
                          "w-full px-4 py-4 text-left transition hover:bg-slate-50 " +
                          (selectedId === item.id ? "bg-blue-50/70" : "bg-white")
                        }
                        aria-pressed={selectedId === item.id}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <b className="block truncate text-sm text-slate-900">{item.fullName || "Unnamed Customer"}</b>
                            <span className="mt-1 block truncate text-xs text-slate-500">{item.email}</span>
                            <span className="mt-1 block text-xs text-slate-500">{readable(item.identityType)}</span>
                          </div>
                          <span className={"shrink-0 rounded-full border px-2 py-1 text-[10px] font-bold " + statusClass(item.status)}>
                            {readable(item.status)}
                          </span>
                        </div>
                        <span className="mt-3 block text-[11px] text-slate-400">Submitted {formatDate(item.submittedAt)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section className="surface-card min-w-0" aria-labelledby="identity-detail-heading">
                <div className="surface-heading">
                  <div>
                    <h2 id="identity-detail-heading">Document review</h2>
                    <p>Identity documents are displayed only in this authenticated Admin workspace.</p>
                  </div>
                </div>

                {loadingDetail ? (
                  <div className="empty-state"><span className="mini-spinner" aria-hidden="true" /><p>Opening identity documents…</p></div>
                ) : !detail ? (
                  <div className="empty-state">
                    <div className="empty-icon" aria-hidden="true">▤</div>
                    <h3>Select a submission</h3>
                    <p>Choose an item from the queue to view the submitted identity document.</p>
                  </div>
                ) : (
                  <div className="space-y-5 p-4 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-lg font-extrabold text-slate-900">{detail.fullName}</h3>
                        <p className="mt-1 text-sm text-slate-600">{detail.email} · {detail.phone || "No phone number"}</p>
                        <p className="mt-1 text-xs text-slate-500">{readable(detail.identityType)} · Submitted {formatDate(detail.submittedAt)}</p>
                      </div>
                      <span className={"rounded-full border px-3 py-1.5 text-xs font-bold " + statusClass(detail.status)}>
                        {readable(detail.status)}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className="min-w-0">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <b className="text-xs font-bold text-slate-700">
                            {detail.identityType === "passport" ? "Passport bio-data page" : "National ID · Front"}
                          </b>
                          <a href={detail.frontImageUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-blue-700 underline">Open original</a>
                        </div>
                        <a href={detail.frontImageUrl} target="_blank" rel="noopener noreferrer">
                          <img
                            src={detail.frontImageUrl}
                            alt={detail.identityType === "passport" ? "Passport bio-data page" : "Front of National ID"}
                            className="max-h-[440px] w-full rounded-xl border border-slate-200 bg-slate-50 object-contain"
                          />
                        </a>
                      </div>
                      {detail.backImageUrl ? (
                        <div className="min-w-0">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <b className="text-xs font-bold text-slate-700">National ID · Back</b>
                            <a href={detail.backImageUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-blue-700 underline">Open original</a>
                          </div>
                          <a href={detail.backImageUrl} target="_blank" rel="noopener noreferrer">
                            <img
                              src={detail.backImageUrl}
                              alt="Back of National ID"
                              className="max-h-[440px] w-full rounded-xl border border-slate-200 bg-slate-50 object-contain"
                            />
                          </a>
                        </div>
                      ) : null}
                    </div>

                    {detail.rejectionReason ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                        Previous review note: {detail.rejectionReason}
                      </div>
                    ) : null}

                    {detail.status === "pending" ? (
                      <div className="space-y-4 border-t border-slate-200 pt-5">
                        <div>
                          <h4 className="text-sm font-extrabold text-slate-900">Review decision</h4>
                          <p className="mt-1 text-xs text-slate-500">A reason is required when rejecting or requesting a replacement.</p>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          {([
                            ["approved", "Approve", "border-green-300 bg-green-50 text-green-800"],
                            ["rejected", "Reject", "border-red-300 bg-red-50 text-red-800"],
                            ["resubmission_required", "Request resubmission", "border-amber-300 bg-amber-50 text-amber-900"],
                          ] as Array<[Decision, string, string]>).map(([value, label, selectedClass]) => (
                            <button
                              type="button"
                              key={value}
                              aria-pressed={decision === value}
                              onClick={() => setDecision(value)}
                              className={
                                "rounded-xl border px-3 py-3 text-xs font-bold transition " +
                                (decision === value ? selectedClass : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50")
                              }
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        {reasonRequired ? (
                          <div className="space-y-2">
                            <label htmlFor="identity-review-reason" className="block text-xs font-bold text-slate-700">Reason for Customer</label>
                            <textarea
                              id="identity-review-reason"
                              value={reason}
                              onChange={(event) => setReason(event.target.value.slice(0, 1000))}
                              rows={4}
                              maxLength={1000}
                              placeholder="Explain clearly what is incorrect or what the Customer must submit again."
                              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                            />
                            <p className="text-right text-[11px] text-slate-400">{reason.trim().length}/1000 characters · Minimum 10</p>
                          </div>
                        ) : null}

                        <button
                          type="button"
                          className="button button-large"
                          onClick={() => void submitDecision()}
                          disabled={reviewing || (reasonRequired && reason.trim().length < 10)}
                          aria-busy={reviewing}
                        >
                          {reviewing ? "Saving review…" : decision === "approved" ? "Approve identity" : decision === "rejected" ? "Reject identity" : "Request new documents"}
                        </button>
                      </div>
                    ) : (
                      <p className="border-t border-slate-200 pt-4 text-xs text-slate-500">
                        This submission has already been reviewed. A new Customer upload creates a separate submission and review record.
                      </p>
                    )}
                  </div>
                )}
              </section>
            </div>
          </div>

          <footer className="app-footer">
            <span>SaMi Administration</span>
            <span>Customer identity review</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
