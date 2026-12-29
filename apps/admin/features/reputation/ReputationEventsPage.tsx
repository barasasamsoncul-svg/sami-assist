"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Brand from "@/components/Brand";
import CustomerReputationPolicyPanel from "@/apps/admin/features/reputation/CustomerReputationPolicyPanel";
import { isReversibleReputationEvent } from "@/apps/runner/server/reputation-performance-metrics.mjs";

type EventResponse = {
  ok: boolean;
  error?: string;
  alreadyRecorded?: boolean;
  event?: {
    id: string;
    event_type: string;
    severity: string | null;
    delta: number | string;
  };
};

type LedgerEvent = {
  id: string;
  event_type: string;
  severity: string | null;
  delta: number | string;
  description: string;
  source_type: string;
  source_ref: string;
  reverses_event_id: string | null;
  created_at: string;
};

type ResolvedTicket = {
  id: string;
  public_code: string;
  subject: string;
  status: string;
  related_errand_id: string | null;
};

type TicketLookupResponse = {
  ok: boolean;
  error?: string;
  ticket?: { id: string; customerId: string; errandId: string };
  runner?: { id: string; jobId: string };
};

type SeverityPolicy = {
  severity: "minor" | "moderate" | "serious" | "critical";
  deduction_amount: number | string;
  is_active: boolean;
};

type SeverityPolicyResponse = {
  ok: boolean;
  error?: string;
  message?: string;
  policies?: SeverityPolicy[];
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const fieldStyle = {
  width: "100%",
  minHeight: 44,
  padding: "10px 12px",
  border: "1px solid #CBD5E1",
  borderRadius: 9,
  background: "#FFFFFF",
  color: "#142B3A",
};

export default function ReputationEventsPage() {
  const [subjectType, setSubjectType] = useState<"customer" | "runner">("customer");
  const [subjectRef, setSubjectRef] = useState("");
  const [eventKind, setEventKind] = useState("complaint");
  const [reversesEventId, setReversesEventId] = useState("");
  const [severity, setSeverity] = useState("minor");
  const [description, setDescription] = useState("");
  const [sourceType, setSourceType] = useState<"admin_review" | "support_ticket">("support_ticket");
  const [sourceRef, setSourceRef] = useState("");
  const [resolvedTickets, setResolvedTickets] = useState<ResolvedTicket[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [loadingMoreTickets, setLoadingMoreTickets] = useState(false);
  const [ticketPaging, setTicketPaging] = useState({
    resolvedOffset: 0,
    closedOffset: 0,
    resolvedHasMore: false,
    closedHasMore: false,
  });
  const [ticketLookupError, setTicketLookupError] = useState("");
  const [verified, setVerified] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ledgerEvents, setLedgerEvents] = useState<LedgerEvent[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState("");
  const [ledgerRefresh, setLedgerRefresh] = useState(0);
  const [ledgerHasMore, setLedgerHasMore] = useState(false);
  const [ledgerNextOffset, setLedgerNextOffset] = useState(0);
  const [ledgerLoadingMore, setLedgerLoadingMore] = useState(false);
  const [ledgerMoreError, setLedgerMoreError] = useState("");
  const [severityPolicies, setSeverityPolicies] = useState<SeverityPolicy[]>([]);
  const [severityPolicyLoading, setSeverityPolicyLoading] = useState(true);
  const [severityPolicySaving, setSeverityPolicySaving] = useState(false);
  const [severityPolicyError, setSeverityPolicyError] = useState("");
  const [severityPolicyNotice, setSeverityPolicyNotice] = useState("");

  const activeSeverityPolicy = severityPolicies.find(
    (policy) => policy.severity === severity && policy.is_active,
  );

  useEffect(() => {
    let active = true;
    setSeverityPolicyLoading(true);
    setSeverityPolicyError("");
    fetch("/api/admin/reputation-severity-policy", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.assign("/admin/login");
          throw new Error("Administrator session expired.");
        }
        const data = (await response.json()) as SeverityPolicyResponse;
        if (!response.ok || !data.ok || !Array.isArray(data.policies)) {
          throw new Error(data.error || "Verified-issue deduction settings could not be loaded.");
        }
        if (active) {
          setSeverityPolicies(data.policies);
          setSeverity((current) =>
            data.policies!.some((item) => item.severity === current && item.is_active)
              ? current
              : data.policies!.find((item) => item.is_active)?.severity ?? "minor",
          );
        }
      })
      .catch((cause) => {
        if (active) {
          setSeverityPolicyError(
            cause instanceof Error ? cause.message : "Verified-issue deduction settings could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (active) setSeverityPolicyLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function saveSeverityPolicy() {
    setSeverityPolicySaving(true);
    setSeverityPolicyError("");
    setSeverityPolicyNotice("");
    try {
      const policies = severityPolicies.map((policy) => ({
        severity: policy.severity,
        deductionAmount: Number(policy.deduction_amount),
        isActive: policy.is_active,
      }));
      const response = await fetch("/api/admin/reputation-severity-policy", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policies }),
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = (await response.json()) as SeverityPolicyResponse;
      if (!response.ok || !data.ok || !Array.isArray(data.policies)) {
        throw new Error(data.error || "Verified-issue deduction settings could not be saved.");
      }
      setSeverityPolicies(data.policies);
      setSeverityPolicyNotice(data.message || "Verified-issue deduction settings saved.");
    } catch (cause) {
      setSeverityPolicyError(
        cause instanceof Error ? cause.message : "Verified-issue deduction settings could not be saved.",
      );
    } finally {
      setSeverityPolicySaving(false);
    }
  }

  useEffect(() => {
    if (sourceType !== "support_ticket") {
      setResolvedTickets([]);
      setTicketPaging({
        resolvedOffset: 0,
        closedOffset: 0,
        resolvedHasMore: false,
        closedHasMore: false,
      });
      return;
    }

    let active = true;
    setLoadingTickets(true);
    setTicketLookupError("");
    setResolvedTickets([]);
    setTicketPaging({
      resolvedOffset: 0,
      closedOffset: 0,
      resolvedHasMore: false,
      closedHasMore: false,
    });

    Promise.all([
      fetch("/api/support/tickets?status=resolved&limit=100&offset=0", {
        credentials: "same-origin",
        cache: "no-store",
      }),
      fetch("/api/support/tickets?status=closed&limit=100&offset=0", {
        credentials: "same-origin",
        cache: "no-store",
      }),
    ])
      .then(async ([resolvedResponse, closedResponse]) => {
        if (!resolvedResponse.ok || !closedResponse.ok) {
          throw new Error("Resolved support tickets could not be loaded.");
        }
        const [resolvedData, closedData] = await Promise.all([
          resolvedResponse.json(),
          closedResponse.json(),
        ]);
        const items = [
          ...(Array.isArray(resolvedData.tickets) ? resolvedData.tickets : []),
          ...(Array.isArray(closedData.tickets) ? closedData.tickets : []),
        ] as ResolvedTicket[];
        const unique = new Map(items.map((ticket) => [ticket.id, ticket]));
        if (active) {
          setResolvedTickets([...unique.values()]);
          setTicketPaging({
            resolvedOffset: Number.isSafeInteger(resolvedData.nextOffset)
              ? resolvedData.nextOffset
              : (Array.isArray(resolvedData.tickets) ? resolvedData.tickets.length : 0),
            closedOffset: Number.isSafeInteger(closedData.nextOffset)
              ? closedData.nextOffset
              : (Array.isArray(closedData.tickets) ? closedData.tickets.length : 0),
            resolvedHasMore: Boolean(resolvedData.hasMore),
            closedHasMore: Boolean(closedData.hasMore),
          });
        }
      })
      .catch((cause) => {
        if (active) {
          setTicketLookupError(
            cause instanceof Error ? cause.message : "Resolved support tickets could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (active) setLoadingTickets(false);
      });

    return () => { active = false; };
  }, [subjectType, sourceType]);

  async function loadMoreResolvedTickets() {
    if (
      loadingMoreTickets ||
      (!ticketPaging.resolvedHasMore && !ticketPaging.closedHasMore)
    ) return;

    setLoadingMoreTickets(true);
    setTicketLookupError("");
    try {
      const requests: Array<{
        status: "resolved" | "closed";
        offset: number;
      }> = [];
      if (ticketPaging.resolvedHasMore) {
        requests.push({ status: "resolved", offset: ticketPaging.resolvedOffset });
      }
      if (ticketPaging.closedHasMore) {
        requests.push({ status: "closed", offset: ticketPaging.closedOffset });
      }

      const pages = await Promise.all(requests.map(async (request) => {
        const params = new URLSearchParams({
          status: request.status,
          limit: "100",
          offset: String(request.offset),
        });
        const response = await fetch(`/api/support/tickets?${params.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (response.status === 401) {
          window.location.assign("/admin/login");
          throw new Error("Administrator session expired.");
        }
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.tickets)) {
          throw new Error(data.error || "More resolved support tickets could not be loaded.");
        }
        return {
          status: request.status,
          tickets: data.tickets as ResolvedTicket[],
          nextOffset: Number.isSafeInteger(data.nextOffset)
            ? data.nextOffset
            : request.offset + data.tickets.length,
          hasMore: Boolean(data.hasMore),
        };
      }));

      setResolvedTickets((current) => {
        const unique = new Map(current.map((ticket) => [ticket.id, ticket]));
        for (const page of pages) {
          for (const ticket of page.tickets) unique.set(ticket.id, ticket);
        }
        return [...unique.values()];
      });
      setTicketPaging((current) => {
        const next = { ...current };
        for (const page of pages) {
          if (page.status === "resolved") {
            next.resolvedOffset = page.nextOffset;
            next.resolvedHasMore = page.hasMore;
          } else {
            next.closedOffset = page.nextOffset;
            next.closedHasMore = page.hasMore;
          }
        }
        return next;
      });
    } catch (cause) {
      setTicketLookupError(
        cause instanceof Error ? cause.message : "More resolved support tickets could not be loaded.",
      );
    } finally {
      setLoadingMoreTickets(false);
    }
  }

  useEffect(() => {
    const accountRef = subjectRef.trim();
    if (!UUID_PATTERN.test(accountRef)) {
      setLedgerEvents([]);
      setLedgerError("");
      setLedgerHasMore(false);
      setLedgerNextOffset(0);
      setLedgerMoreError("");
      setLedgerLoading(false);
      return;
    }

    let active = true;
    setLedgerLoading(true);
    setLedgerError("");
    setLedgerEvents([]);
    setLedgerHasMore(false);
    setLedgerNextOffset(0);
    setLedgerMoreError("");
    fetch(
      `/api/admin/reputation-events?subjectType=${subjectType}&subjectRef=${encodeURIComponent(accountRef)}&limit=100&offset=0`,
      { credentials: "same-origin", cache: "no-store" },
    )
      .then(async (response) => {
        if (response.status === 401) {
          window.location.assign("/admin/login");
          throw new Error("Administrator session expired.");
        }
        const data = await response.json();
        if (!response.ok || !data.ok || !Array.isArray(data.events)) {
          throw new Error(data.error || "The reputation ledger could not be loaded.");
        }
        if (active) {
          setLedgerEvents(data.events as LedgerEvent[]);
          setLedgerHasMore(Boolean(data.hasMore));
          setLedgerNextOffset(Number.isSafeInteger(data.nextOffset) ? data.nextOffset : data.events.length);
        }
      })
      .catch((cause) => {
        if (active) {
          setLedgerEvents([]);
          setLedgerError(cause instanceof Error ? cause.message : "The reputation ledger could not be loaded.");
        }
      })
      .finally(() => {
        if (active) setLedgerLoading(false);
      });

    return () => { active = false; };
  }, [subjectType, subjectRef, ledgerRefresh]);

  async function loadMoreLedger() {
    if (!ledgerHasMore || ledgerLoadingMore || !UUID_PATTERN.test(subjectRef.trim())) return;
    setLedgerLoadingMore(true);
    setLedgerMoreError("");
    try {
      const params = new URLSearchParams({
        subjectType,
        subjectRef: subjectRef.trim(),
        limit: "100",
        offset: String(ledgerNextOffset),
      });
      const response = await fetch(`/api/admin/reputation-events?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ok || !Array.isArray(data.events)) {
        throw new Error(data.error || "More reputation history could not be loaded.");
      }
      setLedgerEvents((current) => {
        const unique = new Map(current.map((event) => [event.id, event]));
        for (const event of data.events as LedgerEvent[]) unique.set(event.id, event);
        return [...unique.values()];
      });
      setLedgerHasMore(Boolean(data.hasMore));
      setLedgerNextOffset(Number.isSafeInteger(data.nextOffset) ? data.nextOffset : ledgerNextOffset + data.events.length);
    } catch (cause) {
      setLedgerMoreError(cause instanceof Error ? cause.message : "More reputation history could not be loaded.");
    } finally {
      setLedgerLoadingMore(false);
    }
  }

  async function selectSupportTicket(ticketId: string) {
    setSelectedTicketId(ticketId);
    setSourceRef(ticketId);
    setSubjectRef("");
    setTicketLookupError("");
    if (!ticketId) return;

    try {
      const response = await fetch(
        `/api/admin/reputation-events?ticketId=${encodeURIComponent(ticketId)}&subjectType=${subjectType}`,
        { credentials: "same-origin", cache: "no-store" },
      );
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = (await response.json()) as TicketLookupResponse;
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "The selected support ticket could not be verified.");
      }
      const accountRef = subjectType === "customer"
        ? data.ticket?.customerId
        : data.runner?.id;
      if (!accountRef) {
        throw new Error(subjectType === "customer"
          ? "The Customer who owns this support ticket could not be identified."
          : "The Runner assigned to this support ticket could not be identified.");
      }
      setSubjectRef(accountRef);
    } catch (cause) {
      setTicketLookupError(
        cause instanceof Error ? cause.message : "The support ticket could not be verified.",
      );
    }
  }

  async function submit() {
    if (!subjectRef.trim() || !description.trim()) {
      setError("Enter the account reference and a clear description of the verified issue.");
      return;
    }
    if (!verified) {
      setError("Confirm that the issue has been reviewed and verified before applying a deduction.");
      return;
    }
    if (sourceType === "support_ticket" && !sourceRef.trim()) {
      setError("Enter the support ticket ID that supports this decision.");
      return;
    }
    if (eventKind === "reversal" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reversesEventId.trim())) {
      setError("Enter the original verified deduction event UUID to reverse.");
      return;
    }

    // Generate a single incident UUID and retain it in state after failures.
    // A retry therefore reuses exactly the same database idempotency key.
    const storedIncidentRef = sourceType === "admin_review"
      ? window.sessionStorage.getItem("sami-admin-reputation-incident-ref") || ""
      : "";
    const incidentRef = sourceType === "support_ticket"
      ? sourceRef.trim()
      : sourceRef.trim() || storedIncidentRef || crypto.randomUUID();
    if (sourceType === "admin_review") {
      window.sessionStorage.setItem("sami-admin-reputation-incident-ref", incidentRef);
      if (!sourceRef.trim()) setSourceRef(incidentRef);
    }

    setSaving(true);
    setError("");
    setNotice("");

    try {
      const response = await fetch("/api/admin/reputation-events", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectType,
          subjectRef: subjectRef.trim(),
          eventKind,
          severity,
          description: description.trim(),
          sourceType,
          sourceRef: incidentRef,
          ...(eventKind === "reversal" ? { reversesEventId: reversesEventId.trim() } : {}),
        }),
      });

      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }

      const data = (await response.json()) as EventResponse;
      if (!response.ok || !data.ok || !data.event) {
        throw new Error(data.error || "The reputation event could not be recorded.");
      }

      const adjustment = Number(data.event.delta);
      setNotice(
        data.event.event_type === "good_behaviour"
          ? `Verified good behaviour ${data.alreadyRecorded ? "was already recorded" : "recorded"}. The star-rating score was not changed; any configured performance points were applied.`
          : `Verified ${data.event.event_type.replaceAll("_", " ")} ${data.alreadyRecorded ? "was already recorded" : "recorded"}. ${adjustment === 0 ? "No star-rating adjustment was made." : `${Math.abs(adjustment).toFixed(2)} reputation points ${adjustment < 0 ? "deducted" : "restored"} for this ${subjectType} account.`}`,
      );
      setDescription("");
      setReversesEventId("");
      setSourceRef("");
      window.sessionStorage.removeItem("sami-admin-reputation-incident-ref");
      setSelectedTicketId("");
      setVerified(false);
      setLedgerRefresh((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The reputation event could not be recorded.");
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    const response = await fetch("/api/admin/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    if (response.ok) window.location.assign("/admin/login");
    else setError("Administrator sign-out could not be completed.");
  }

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
          <Link className="nav-item" href="/admin"><span className="nav-glyph">⌂</span>Overview</Link>
          <div className="workspace-label">OPERATIONS</div>
          <Link className="nav-item" href="/admin/errands"><span className="nav-glyph">↗</span>Errands</Link>
          <Link className="nav-item" href="/admin/support"><span className="nav-glyph">✉</span>Support inbox</Link>
          <Link className="nav-item" href="/admin/runner-applications"><span className="nav-glyph">♙</span>Runner applications</Link>
          <Link className="nav-item" href="/admin/runner-vehicle-changes"><span className="nav-glyph">◈</span>Vehicle changes</Link>
          <Link className="nav-item" href="/admin/transport-pricing"><span className="nav-glyph">₤</span>Transport pricing</Link>
          <Link className="nav-item" href="/admin/customer-rating-reasons"><span className="nav-glyph">★</span>Customer rating reasons</Link>
          <Link className="nav-item" href="/admin/runner-performance"><span className="nav-glyph">◆</span>Runner performance</Link>
          <Link className="nav-item current" href="/admin/reputation" aria-current="page"><span className="nav-glyph">!</span>Reputation review</Link>
          <div className="workspace-label">ACCOUNT</div>
          <Link className="nav-item" href="/admin/security"><span className="nav-glyph">⚙</span>Security settings</Link>
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <div className="avatar">SA</div>
            <div className="sidebar-profile-copy"><b>SaMi Administrator</b><small>Admin workspace</small></div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="breadcrumbs"><Link href="/admin">Admin</Link><span>/</span><strong>Reputation review</strong></nav>
          <div className="topbar-actions">
            <span className="account-pill"><i />Admin session</span>
            <button className="button ghost" type="button" onClick={logout}>Sign out</button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">CUSTOMER AND RUNNER QUALITY</div>
              <h1>Reputation review</h1>
              <p>Record a reputation deduction only after Operations has reviewed and verified the complaint, issue or behaviour. An unverified support ticket does not change a score.</p>
            </div>
          </div>

          {error ? <div className="alert error" role="alert">{error}</div> : null}
          {notice ? <div className="alert" role="status">{notice}</div> : null}

          <div className="view-stack">
            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Record a verified issue</h2>
                  <p>Customer deductions and reversals must be supported by a resolved or closed ticket linked to that Customer's errand. Runner decisions may use a verified Admin review or a resolved support ticket linked to the Runner's assignment.</p>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 16 }}>
                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  Account type
                  <select value={subjectType} onChange={(event) => {
                    const next = event.target.value as "customer" | "runner";
                    setSubjectType(next);
                    setSourceType(next === "customer" ? "support_ticket" : "admin_review");
                    if (next === "customer" && eventKind === "good_behaviour") {
                      setEventKind("complaint");
                    }
                    setSourceRef("");
                    setSelectedTicketId("");
                    setSubjectRef("");
                    setTicketLookupError("");
                  }} style={fieldStyle}>
                    <option value="customer">Customer</option>
                    <option value="runner">Runner</option>
                  </select>
                </label>

                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  Account UUID
                  <input value={subjectRef} onChange={(event) => setSubjectRef(event.target.value)} placeholder="Paste Customer or Runner UUID" style={fieldStyle} />
                </label>

                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  {eventKind === "good_behaviour" ? "Verified conduct type" : "Verified issue type"}
                  <select value={eventKind} onChange={(event) => {
                    const next = event.target.value;
                    setEventKind(next);
                    if (next === "good_behaviour") {
                      setSourceType(subjectType === "customer" ? "support_ticket" : "admin_review");
                      setSourceRef("");
                      setSelectedTicketId("");
                      setTicketLookupError("");
                    }
                  }} style={fieldStyle}>
                    <option value="complaint">Complaint</option>
                    <option value="general_issue">General issue</option>
                    <option value="behaviour">Behaviour issue</option>
                    {subjectType === "runner" ? <option value="good_behaviour">Good behaviour</option> : null}
                    <option value="reversal">Reverse a verified deduction</option>
                  </select>
                </label>

                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  Severity
                  <select value={severity} disabled={eventKind === "reversal" || eventKind === "good_behaviour" || severityPolicyLoading || !severityPolicies.length} onChange={(event) => setSeverity(event.target.value)} style={fieldStyle}>
                    {severityPolicies.map((policy) => (
                      <option key={policy.severity} value={policy.severity} disabled={!policy.is_active}>
                        {policy.severity.charAt(0).toUpperCase() + policy.severity.slice(1)}
                        {" · −"}{Number(policy.deduction_amount).toFixed(2)}
                        {!policy.is_active ? " · inactive" : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  Evidence source
                  <select value={sourceType} onChange={(event) => {
                    const next = event.target.value as "admin_review" | "support_ticket";
                    setSourceType(next);
                    window.sessionStorage.removeItem("sami-admin-reputation-incident-ref");
                    setSourceRef("");
                    setSelectedTicketId("");
                    setSubjectRef("");
                    setTicketLookupError("");
                  }} style={fieldStyle}>
                    {subjectType === "runner" ? <option value="admin_review">Admin review record</option> : null}
                    <option value="support_ticket">Resolved support ticket</option>
                  </select>
                </label>

                <label style={{ display: "grid", gap: 6, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  {sourceType === "support_ticket" ? "Resolved support ticket" : "Support ticket"}
                  {sourceType === "support_ticket" ? (
                    <select value={selectedTicketId} onChange={(event) => void selectSupportTicket(event.target.value)} style={fieldStyle}>
                      <option value="">{loadingTickets ? "Loading resolved tickets…" : "Choose a resolved or closed ticket"}</option>
                      {resolvedTickets.map((ticket) => (
                        <option key={ticket.id} value={ticket.id}>
                          {ticket.public_code} · {ticket.subject}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input value="" disabled placeholder="Runner Admin review does not require a support ticket" style={fieldStyle} />
                  )}
                </label>
                {sourceType === "support_ticket" && (ticketPaging.resolvedHasMore || ticketPaging.closedHasMore) ? (
                  <button
                    type="button"
                    className="button ghost"
                    disabled={loadingMoreTickets || loadingTickets}
                    onClick={() => void loadMoreResolvedTickets()}
                  >
                    {loadingMoreTickets ? "Loading tickets…" : "Load more resolved tickets"}
                  </button>
                ) : null}
              </div>

              {eventKind === "reversal" ? (
                <label style={{ display: "grid", gap: 6, marginTop: 16, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                  Original verified deduction event UUID
                  <input value={reversesEventId} onChange={(event) => setReversesEventId(event.target.value)} placeholder="Paste the original event UUID" style={fieldStyle} />
                </label>
              ) : null}

              {sourceType === "support_ticket" && ticketLookupError ? <div className="alert error" role="alert">{ticketLookupError}</div> : null}
              {sourceType === "support_ticket" && subjectRef ? <div className="alert" role="status">The ticket is verified and linked to {subjectType === "customer" ? "Customer" : "Runner"} {subjectRef}.</div> : null}
              {sourceType === "support_ticket" && !loadingTickets && resolvedTickets.length === 0 && !ticketLookupError ? <div className="alert" role="status">No resolved or closed support tickets are available.</div> : null}

              <label style={{ display: "grid", gap: 6, marginTop: 16, color: "#142B3A", fontWeight: 700, fontSize: 13 }}>
                {eventKind === "good_behaviour" ? "Positive conduct summary" : "Verified issue summary"}
                <textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1200} rows={5} placeholder="Describe the verified conduct or incident and the evidence reviewed." style={{ ...fieldStyle, minHeight: 120, resize: "vertical" }} />
              </label>

              <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 18, color: "#142B3A", fontSize: 13, lineHeight: 1.5 }}>
                <input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} style={{ marginTop: 3 }} />
                <span>{eventKind === "reversal"
                  ? "I confirm that this original deduction was reviewed and should be reversed."
                  : eventKind === "good_behaviour"
                    ? "I confirm that this positive conduct has been reviewed and verified for recognition."
                    : "I confirm that this issue has been reviewed and verified, and that the selected account is responsible for it."}</span>
              </label>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, marginTop: 18, flexWrap: "wrap" }}>
                <span style={{ color: "#64748B", fontSize: 13 }}>
                  {eventKind === "reversal"
                    ? "This action restores the original automatic or verified deduction once and records the reversal."
                    : eventKind === "good_behaviour"
                      ? "This records verified positive conduct and applies only the configured performance points."
                      : activeSeverityPolicy
                      ? `This action deducts ${Number(activeSeverityPolicy.deduction_amount).toFixed(2)} reputation points and is retained in the audit ledger.`
                      : "No active deduction is configured for this severity. Save an active Admin policy before recording this issue."}
                </span>
                <button type="button" className="button" disabled={saving || !verified || severityPolicyLoading || ((eventKind !== "reversal" && eventKind !== "good_behaviour") && !activeSeverityPolicy)} onClick={() => void submit()}>
                  {saving ? "Recording…" : eventKind === "reversal" ? "Reverse deduction" : eventKind === "good_behaviour" ? "Record good behaviour" : "Apply verified deduction"}
                </button>
              </div>
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Reputation ledger</h2>
                  <p>Recorded adjustments for the selected account. A reversed deduction remains visible for audit history.</p>
                </div>
                {UUID_PATTERN.test(subjectRef.trim()) ? <span className="account-pill">{ledgerEvents.length} events loaded</span> : null}
              </div>
              {!UUID_PATTERN.test(subjectRef.trim()) ? (
                <p className="muted">Enter a Customer or Runner UUID above to inspect its reputation history.</p>
              ) : ledgerLoading ? (
                <p className="muted">Loading reputation history…</p>
              ) : ledgerError ? (
                <div className="alert error" role="alert">{ledgerError}</div>
              ) : ledgerEvents.length === 0 ? (
                <p className="muted">No reputation events have been recorded for this account.</p>
              ) : (
                <>
                  <div style={{ display: "grid", gap: 10, maxHeight: 420, overflowY: "auto" }}>
                    {ledgerEvents.map((item) => {
                      const alreadyReversed = ledgerEvents.some((candidate) =>
                        candidate.event_type === "reversal" && candidate.reverses_event_id === item.id
                      );
                      const delta = Number(item.delta);
                      return (
                        <div key={item.id} style={{ border: "1px solid #E2E8F0", borderRadius: 10, padding: 12, display: "grid", gap: 7 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                            <strong style={{ color: "#142B3A", textTransform: "capitalize" }}>{item.event_type.replaceAll("_", " ")}</strong>
                            <strong style={{ color: delta < 0 ? "#B42318" : "#18794E" }}>{delta > 0 ? "+" : ""}{delta.toFixed(2)}</strong>
                          </div>
                          <p style={{ margin: 0, color: "#475467", fontSize: 13 }}>{item.description}</p>
                          <div style={{ color: "#667085", fontSize: 11, overflowWrap: "anywhere" }}>
                            {new Date(item.created_at).toLocaleString("en-KE")} · {item.source_type} · {item.id}
                          </div>
                          {delta < 0 && isReversibleReputationEvent(item.event_type) ? (
                            <div>
                              {alreadyReversed
                                ? <span style={{ color: "#18794E", fontSize: 12, fontWeight: 700 }}>Reversed</span>
                                : <button
                                    type="button"
                                    className="button ghost"
                                    onClick={() => {
                                      setEventKind("reversal");
                                      setSourceType(subjectType === "customer" ? "support_ticket" : "admin_review");
                                      setSourceRef("");
                                      setSelectedTicketId("");
                                      setReversesEventId(item.id);
                                      setDescription(`Reversal of ${item.event_type.replaceAll("_", " ")}: ${item.description}`);
                                      setVerified(false);
                                      setError("");
                                      setNotice("");
                                      window.sessionStorage.removeItem("sami-admin-reputation-incident-ref");
                                    }}
                                  >Reverse this deduction</button>}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                  {ledgerMoreError ? <div className="alert error" role="alert">{ledgerMoreError}</div> : null}
                  {ledgerHasMore ? (
                    <button type="button" className="button ghost" disabled={ledgerLoadingMore} onClick={() => void loadMoreLedger()}>
                      {ledgerLoadingMore ? "Loading more history…" : "Load more history"}
                    </button>
                  ) : null}
                </>
              )}
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Verified-issue deduction policy</h2>
                  <p>Configure reputation deductions independently from Runner performance points. Changes apply to new verified cases; existing ledger entries remain unchanged.</p>
                </div>
                <button type="button" className="button" onClick={() => void saveSeverityPolicy()} disabled={severityPolicyLoading || severityPolicySaving || severityPolicies.length !== 4}>
                  {severityPolicySaving ? "Saving…" : "Save deduction policy"}
                </button>
              </div>
              {severityPolicyLoading ? <p className="muted">Loading severity policy…</p> : null}
              {severityPolicyError ? <div className="alert error" role="alert">{severityPolicyError}</div> : null}
              {severityPolicyNotice ? <div className="alert" role="status">{severityPolicyNotice}</div> : null}
              {severityPolicies.length ? (
                <div style={{ display: "grid", gap: 10 }}>
                  {severityPolicies.map((policy) => (
                    <div key={policy.severity} style={{ display: "grid", gridTemplateColumns: "minmax(130px,1fr) minmax(150px,220px) minmax(160px,220px)", gap: 12, alignItems: "center", padding: 12, border: "1px solid #E2E8F0", borderRadius: 10 }}>
                      <strong style={{ textTransform: "capitalize", color: "#142B3A" }}>{policy.severity}</strong>
                      <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                        Reputation deduction (0–5)
                        <input
                          type="number"
                          min={0}
                          max={5}
                          step={0.01}
                          value={policy.deduction_amount}
                          onChange={(event) => setSeverityPolicies((current) => current.map((item) =>
                            item.severity === policy.severity
                              ? { ...item, deduction_amount: event.target.value }
                              : item
                          ))}
                          style={fieldStyle}
                        />
                      </label>
                      <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#142B3A", fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={policy.is_active}
                          onChange={(event) => setSeverityPolicies((current) => current.map((item) =>
                            item.severity === policy.severity
                              ? { ...item, is_active: event.target.checked }
                              : item
                          ))}
                        />
                        Apply to new verified cases
                      </label>
                    </div>
                  ))}
                </div>
              ) : !severityPolicyLoading && !severityPolicyError ? (
                <p className="muted">No severity rules are configured.</p>
              ) : null}
              <p style={{ color: "#64748B", fontSize: 13, marginTop: 14 }}>Customer-initiated errand cancellations use their separate automatic policy. Runner-initiated accepted-errand cancellations affect cancellation rate and dispatch priority, not the Runner's star rating.</p>
            </section>

            <CustomerReputationPolicyPanel />
          </div>

          <footer className="app-footer"><span>SaMi Administration</span><span>Reputation audit management</span></footer>
        </main>
      </div>
    </div>
  );
}
