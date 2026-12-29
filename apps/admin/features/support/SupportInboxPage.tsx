"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Brand from "@/components/Brand";

type TicketStatus = "open" | "in_progress" | "waiting_customer" | "resolved" | "closed";

type SupportTicket = {
  id: string;
  public_code: string;
  customer_id?: string | null;
  requester_type?: "customer" | "runner";
  requester_name?: string | null;
  runner_ref?: string | null;
  runner_tier_snapshot?: string | null;
  support_priority?: number;
  support_response_target_minutes?: number | null;
  response_due_at?: string | null;
  first_response_at?: string | null;
  related_errand_id: string | null;
  category: string;
  subject: string;
  status: TicketStatus;
  created_at: string;
  updated_at: string;
  resolved_at?: string | null;
  customer_name?: string;
  customer_email?: string;
  errand_public_code?: string | null;
  errand_title?: string | null;
};

type SupportMessage = {
  id: number | string;
  sender_role: "customer" | "runner" | "admin";
  sender_name: string;
  message: string;
  is_internal?: boolean;
  created_at: string;
};

type TicketDetail = {
  ticket: SupportTicket;
  messages: SupportMessage[];
};

const STATUSES: TicketStatus[] = [
  "open",
  "in_progress",
  "waiting_customer",
  "resolved",
  "closed",
];

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-KE", {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

export default function SupportInboxPage() {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [loadingTickets, setLoadingTickets] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"all" | TicketStatus>("all");
  const [message, setMessage] = useState("");
  const [isInternal, setIsInternal] = useState(true);
  const [nextStatus, setNextStatus] = useState<TicketStatus>("in_progress");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadTickets = useCallback(async (offset = 0, append = false) => {
    if (append) setLoadingMore(true);
    else setLoadingTickets(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "100", offset: String(offset) });
      if (filterStatus !== "all") params.set("status", filterStatus);
      const response = await fetch(`/api/support/tickets?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.tickets)) {
        throw new Error(data.error || "Support tickets could not be loaded.");
      }
      const nextTickets = data.tickets as SupportTicket[];
      setTickets((current) => append ? [...current, ...nextTickets] : nextTickets);
      setHasMore(Boolean(data.hasMore));
      setNextOffset(Number.isSafeInteger(data.nextOffset) ? data.nextOffset : offset + nextTickets.length);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Support tickets could not be loaded.");
    } finally {
      setLoadingTickets(false);
      setLoadingMore(false);
    }
  }, [filterStatus]);

  const loadDetail = useCallback(async (ticketId: string) => {
    if (!ticketId) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    setError("");
    try {
      const response = await fetch(`/api/support/tickets/${encodeURIComponent(ticketId)}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ticket || !Array.isArray(data.messages)) {
        throw new Error(data.error || "The support conversation could not be loaded.");
      }
      setDetail(data as TicketDetail);
      setNextStatus(data.ticket.status);
    } catch (cause) {
      setDetail(null);
      setError(cause instanceof Error ? cause.message : "The support conversation could not be loaded.");
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const visibleTickets = tickets;

  async function saveMessage() {
    if (!selectedId || !message.trim()) {
      setError("Enter a support note or reply before saving.");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `/api/support/tickets/${encodeURIComponent(selectedId)}/messages`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: message.trim(),
            isInternal,
            status: nextStatus,
          }),
        },
      );
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ticket) {
        throw new Error(data.error || "The support update could not be saved.");
      }
      setMessage("");
      setNotice(
        nextStatus === "resolved" || nextStatus === "closed"
          ? `Ticket ${data.ticket.public_code} is ${nextStatus}. It may now be used as evidence in Reputation Review after the issue is verified.`
          : `Ticket ${data.ticket.public_code} was updated.`,
      );
      await Promise.all([loadDetail(selectedId), loadTickets()]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The support update could not be saved.");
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
          <Link className="nav-item" href="/admin/support" aria-current="page"><span className="nav-glyph">✉</span>Support inbox</Link>
          <Link className="nav-item" href="/admin/runner-applications"><span className="nav-glyph">♙</span>Runner applications</Link>
          <Link className="nav-item" href="/admin/runner-vehicle-changes"><span className="nav-glyph">◈</span>Vehicle changes</Link>
          <Link className="nav-item" href="/admin/transport-pricing"><span className="nav-glyph">₤</span>Transport pricing</Link>
          <Link className="nav-item" href="/admin/customer-rating-reasons"><span className="nav-glyph">★</span>Customer rating reasons</Link>
          <Link className="nav-item" href="/admin/runner-performance"><span className="nav-glyph">◆</span>Runner performance</Link>
          <Link className="nav-item" href="/admin/reputation"><span className="nav-glyph">!</span>Reputation review</Link>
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
          <nav className="breadcrumbs"><Link href="/admin">Admin</Link><span>/</span><strong>Support inbox</strong></nav>
          <div className="topbar-actions">
            <span className="account-pill"><i />Admin session</span>
            <button className="button ghost" type="button" onClick={logout}>Sign out</button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">CUSTOMER CARE</div>
              <h1>Support inbox</h1>
              <p>Review errand-linked complaints, communicate with Customers and resolve tickets. Resolving a ticket does not automatically deduct reputation points; verification and the separate Reputation Review action are still required.</p>
            </div>
            <div className="page-heading-actions">
              <button className="button ghost" type="button" onClick={() => void loadTickets()} disabled={loadingTickets}>Refresh</button>
              <Link className="button ghost" href="/admin/reputation">Reputation review</Link>
            </div>
          </div>

          {error ? <div className="alert error" role="alert">{error}</div> : null}
          {notice ? <div className="alert" role="status">{notice}</div> : null}

          <div style={{ display: "grid", gridTemplateColumns: "minmax(280px, 0.95fr) minmax(420px, 1.5fr)", gap: 20, alignItems: "start" }}>
            <section className="surface-card">
              <div className="surface-heading">
                <div><h2>Tickets</h2><p>{tickets.length} recent support requests</p></div>
              </div>
              <label style={{ display: "grid", gap: 6, marginBottom: 14, color: "#64748B", fontSize: 12, fontWeight: 700 }}>
                Filter by status
                <select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as "all" | TicketStatus)} style={{ width: "100%", minHeight: 42, padding: "8px 10px", border: "1px solid #CBD5E1", borderRadius: 9, background: "#FFFFFF", color: "#142B3A" }}>
                  <option value="all">All statuses</option>
                  {STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                </select>
              </label>
              {loadingTickets ? <p className="muted">Loading tickets…</p> : visibleTickets.length === 0 ? (
                <p className="muted">No tickets match this filter.</p>
              ) : (
                <>
                <div style={{ display: "grid", gap: 8, maxHeight: "68vh", overflowY: "auto" }}>
                  {visibleTickets.map((ticket) => (
                    <button
                      key={ticket.id}
                      type="button"
                      onClick={() => { setSelectedId(ticket.id); setNotice(""); setMessage(""); setIsInternal(true); setError(""); }}
                      style={{
                        textAlign: "left",
                        border: selectedId === ticket.id ? "1px solid #153A5B" : "1px solid #E2E8F0",
                        background: selectedId === ticket.id ? "#F2F6FA" : "#FFFFFF",
                        borderRadius: 10,
                        padding: 12,
                        cursor: "pointer",
                        color: "#142B3A",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                        <strong>{ticket.public_code}</strong>
                        <span style={{ fontSize: 11, textTransform: "capitalize", color: "#64748B" }}>{ticket.status.replaceAll("_", " ")}</span>
                      </div>
                      <div style={{ fontWeight: 700, marginTop: 6 }}>{ticket.subject}</div>
                      <div style={{ fontSize: 12, color: "#64748B", marginTop: 5 }}>
                        {ticket.requester_type === "runner" ? `Runner · ${ticket.runner_tier_snapshot || "Silver"}` : ticket.customer_name || "Customer"} · {ticket.category}
                      </div>
                      {ticket.requester_type === "runner" && Number(ticket.support_priority ?? 0) > 0 ? (
                        <div style={{ fontSize: 11, fontWeight: 700, color: "#153A5B", marginTop: 4 }}>
                          Priority {ticket.support_priority} · {ticket.support_response_target_minutes ? `First response target ${ticket.support_response_target_minutes} min` : "Tier priority"}
                          {ticket.response_due_at ? ` · Due ${formatDate(ticket.response_due_at)}` : ""}
                        </div>
                      ) : null}
                      <div style={{ fontSize: 11, color: "#64748B", marginTop: 5 }}>{formatDate(ticket.updated_at)}
                      </div>
                      <div style={{ fontSize: 11, color: "#64748B", marginTop: 5 }}>{formatDate(ticket.updated_at)}</div>
                    </button>
                  ))}
                </div>
                {hasMore ? (
                  <button
                    type="button"
                    className="button ghost"
                    disabled={loadingMore || loadingTickets}
                    onClick={() => void loadTickets(nextOffset, true)}
                    style={{ marginTop: 12, width: "100%" }}
                  >
                    {loadingMore ? "Loading more tickets…" : "Load more tickets"}
                  </button>
                ) : null}
                </>
              )}
            </section>

            <section className="surface-card">
              {!selectedId ? (
                <div className="empty-state"><h2>Choose a support ticket</h2><p>Select a ticket to review its conversation and update its status.</p></div>
              ) : loadingDetail ? (
                <p className="muted">Loading support conversation…</p>
              ) : detail ? (
                <>
                  <div className="surface-heading">
                    <div>
                      <div className="section-kicker">{detail.ticket.public_code} · {detail.ticket.category}</div>
                      <h2>{detail.ticket.subject}</h2>
                      <p>{detail.ticket.requester_type === "runner" ? `Runner · ${detail.ticket.runner_tier_snapshot || "Silver"}` : detail.ticket.customer_name || "Customer"}{detail.ticket.customer_email ? ` · ${detail.ticket.customer_email}` : ""}</p>
                    </div>
                    <span className="account-pill">{detail.ticket.status.replaceAll("_", " ")}</span>
                  </div>

                  <div style={{ display: "grid", gap: 6, color: "#64748B", fontSize: 12, marginBottom: 16 }}>
                    <div>Related errand: {detail.ticket.errand_public_code || "Not linked"}</div>
                    <div>{detail.ticket.requester_type === "runner" ? "Runner reference" : "Customer ID"}: {detail.ticket.requester_type === "runner" ? detail.ticket.runner_ref || "Unavailable" : detail.ticket.customer_id || "Unavailable"}</div>
                    {detail.ticket.requester_type === "runner" ? (
                      <>
                        <div>Support queue priority: {detail.ticket.support_priority ?? 0}</div>
                        <div>First-response target: {detail.ticket.support_response_target_minutes ? `${detail.ticket.support_response_target_minutes} minutes` : "Standard queue"}</div>
                        <div>First response: {detail.ticket.first_response_at ? formatDate(detail.ticket.first_response_at) : "Awaiting first response"}</div>
                        <div>Response due: {detail.ticket.response_due_at ? formatDate(detail.ticket.response_due_at) : "No tier response target"}</div>
                      </>
                    ) : null}
                    <div>Ticket ID: {detail.ticket.id}</div>
                    {detail.ticket.resolved_at ? <div>Resolved: {formatDate(detail.ticket.resolved_at)}</div> : null}
                  </div>

                  <div style={{ display: "grid", gap: 10, maxHeight: 360, overflowY: "auto", padding: 12, background: "#F8FAFC", border: "1px solid #E2E8F0", borderRadius: 10 }}>
                    {detail.messages.map((item) => (
                      <div key={item.id} style={{ padding: 10, borderRadius: 8, background: item.is_internal ? "#FFF7E6" : "#FFFFFF", border: "1px solid #E2E8F0" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 11, color: "#64748B" }}>
                          <strong style={{ color: "#142B3A" }}>{item.sender_name}</strong>
                          <span>{formatDate(item.created_at)}</span>
                        </div>
                        {item.is_internal ? <div style={{ fontSize: 10, fontWeight: 800, color: "#8A5A00", marginTop: 4 }}>INTERNAL NOTE</div> : null}
                        <p style={{ margin: "8px 0 0", color: "#142B3A", fontSize: 13, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{item.message}</p>
                      </div>
                    ))}
                  </div>

                  <div style={{ marginTop: 18, display: "grid", gap: 12 }}>
                    <label style={{ display: "grid", gap: 6, color: "#142B3A", fontSize: 13, fontWeight: 700 }}>
                      Support update
                      <textarea value={message} onChange={(event) => setMessage(event.target.value)} maxLength={4000} rows={4} placeholder="Write a reply or an internal review note…" style={{ width: "100%", minHeight: 100, padding: 12, border: "1px solid #CBD5E1", borderRadius: 9, color: "#142B3A", resize: "vertical" }} />
                    </label>

                    <div style={{ display: "grid", gridTemplateColumns: "minmax(180px,1fr) minmax(160px,1fr)", gap: 12 }}>
                      <label style={{ display: "grid", gap: 6, color: "#64748B", fontSize: 12, fontWeight: 700 }}>
                        Next status
                        <select value={nextStatus} onChange={(event) => setNextStatus(event.target.value as TicketStatus)} style={{ width: "100%", minHeight: 42, padding: "8px 10px", border: "1px solid #CBD5E1", borderRadius: 9, background: "#FFFFFF", color: "#142B3A" }}>
                          {STATUSES.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                        </select>
                      </label>
                      <label style={{ display: "flex", gap: 8, alignItems: "center", color: "#142B3A", fontSize: 13, paddingTop: 20 }}>
                        <input type="checkbox" checked={isInternal} onChange={(event) => setIsInternal(event.target.checked)} />
                        Save as internal note
                      </label>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <span style={{ color: "#64748B", fontSize: 12 }}>A resolved or closed ticket can be selected in Reputation Review, but still requires a separate verified deduction decision.</span>
                      <button className="button" type="button" disabled={saving || !message.trim()} onClick={() => void saveMessage()}>
                        {saving ? "Saving…" : "Save update"}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <p className="muted">Ticket details are unavailable.</p>
              )}
            </section>
          </div>

          <footer className="app-footer"><span>SaMi Administration</span><span>Customer support operations</span></footer>
        </main>
      </div>
    </div>
  );
}
