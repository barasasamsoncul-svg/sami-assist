"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import Brand from "@/components/Brand";

type Tier = {
  tier_key: string;
  label: string;
  sort_order: number;
  points_required: number | null;
  maximum_cancellation_rate: number | string;
  is_active: boolean;
  purpose: string;
  benefits: string[];
  minimum_acceptance_score: number | string | null;
  minimum_rating: number | string | null;
  minimum_completed_errands: number | string | null;
  dispatch_distance_credit_meters: number | string;
  support_priority: number | string;
  support_response_target_minutes: number | string | null;
};

type PointRule = {
  event_type: string;
  severity: "all" | "minor" | "moderate" | "serious" | "critical";
  label: string;
  points: number;
  qualification_threshold_percent: number | string | null;
  is_active: boolean;
};

type RunnerAcceptanceMetric = {
  runner_id: string;
  runner_name: string;
  account_status: string;
  decision_count: number;
  accepted_count: number;
  declined_count: number;
  expired_count: number;
  acceptance_score: number;
  current_tier_key: string;
  current_tier_label: string;
  current_tier_points: number | string | null;
  performance_points: number;
  next_tier_label: string | null;
  next_tier_points: number | string | null;
  cancellation_sample_size: number;
  cancellation_rate: number | string | null;
};

type ConfigResponse = {
  ok: boolean;
  error?: string;
  tiers?: Tier[];
  pointRules?: PointRule[];
  runnerMetrics?: RunnerAcceptanceMetric[];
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

const ALLOWED_EVENTS = [
  { value: "errand_completed", label: "Completed errand" },
  { value: "positive_customer_rating", label: "Positive Customer rating" },
  { value: "acceptance_rate_qualified", label: "Acceptance rate meets threshold" },
  { value: "low_cancellation_rate", label: "Cancellation rate meets threshold" },
  { value: "verified_complaint", label: "Verified complaint" },
  { value: "verified_general_issue", label: "Verified general issue" },
  { value: "verified_behaviour", label: "Verified behaviour issue" },
  { value: "good_behaviour", label: "Verified good behaviour" },
];
const SEVERITY_EVENTS = new Set([
  "verified_complaint",
  "verified_general_issue",
  "verified_behaviour",
]);
const QUALIFICATION_EVENTS = new Set([
  "acceptance_rate_qualified",
  "low_cancellation_rate",
]);

export default function RunnerPerformancePage() {
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [rules, setRules] = useState<PointRule[]>([]);
  const [runnerMetrics, setRunnerMetrics] = useState<RunnerAcceptanceMetric[]>([]);
  const [newRule, setNewRule] = useState({
    eventType: "errand_completed",
    severity: "all" as PointRule["severity"],
    label: "Completed trip",
    points: "100",
    thresholdPercent: "",
    isActive: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/runner-performance", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = (await response.json()) as ConfigResponse;
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Performance settings could not be loaded.");
      }
      setTiers(Array.isArray(data.tiers) ? data.tiers : []);
      setRules(Array.isArray(data.pointRules) ? data.pointRules : []);
      setRunnerMetrics(Array.isArray(data.runnerMetrics) ? data.runnerMetrics : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Performance settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function updateTier(tierKey: string, pointsRequired: string) {
    setTiers((current) => current.map((tier) =>
      tier.tier_key === tierKey
        ? { ...tier, points_required: pointsRequired.trim() === "" ? null : Number(pointsRequired) }
        : tier,
    ));
  }

  function updateTierActive(tierKey: string, isActive: boolean) {
    setTiers((current) => current.map((tier) =>
      tier.tier_key === tierKey ? { ...tier, is_active: isActive } : tier,
    ));
  }

  function updateRule(eventType: string, severity: PointRule["severity"], changes: Partial<PointRule>) {
    setRules((current) => current.map((rule) =>
      rule.event_type === eventType && rule.severity === severity
        ? { ...rule, ...changes }
        : rule,
    ));
  }

  function addRule() {
    const points = Number(newRule.eventType === "errand_completed" ? 100 : newRule.points);
    if ((!newRule.points.trim() && newRule.eventType !== "errand_completed") || !newRule.label.trim() || !Number.isInteger(points) || points < -100000 || points > 100000) {
      setError("Enter a valid point-rule label and whole-number value.");
      return;
    }
    const severity = SEVERITY_EVENTS.has(newRule.eventType) ? newRule.severity : "all";
    const threshold = newRule.thresholdPercent.trim() === "" ? null : Number(newRule.thresholdPercent);
    if (
      QUALIFICATION_EVENTS.has(newRule.eventType) &&
      (threshold === null || !Number.isFinite(threshold) || threshold < 0 || threshold > 100)
    ) {
      setError("Enter the qualification threshold as a percentage from 0 to 100.");
      return;
    }
    if (newRule.eventType === "errand_completed" && (points !== 100 || !newRule.isActive || severity !== "all")) {
      setError("A completed trip always awards exactly 100 points.");
      return;
    }
    if (
      newRule.isActive &&
      ((["errand_completed", "positive_customer_rating", "acceptance_rate_qualified", "low_cancellation_rate", "good_behaviour"].includes(newRule.eventType) && points <= 0) ||
        (["verified_complaint", "verified_general_issue", "verified_behaviour"].includes(newRule.eventType) && points >= 0))
    ) {
      setError("Active positive performance rules need positive points; verified issue rules need negative points. Deactivate a rule to stop applying it.");
      return;
    }
    if (rules.some((rule) => rule.event_type === newRule.eventType && rule.severity === severity)) {
      setError("This event/severity rule already exists. Edit the existing rule below.");
      return;
    }
    setRules((current) => [...current, {
      event_type: newRule.eventType,
      severity,
      label: newRule.label.trim(),
      points,
      qualification_threshold_percent: threshold,
      is_active: newRule.isActive,
    }].sort((a, b) =>
      a.event_type.localeCompare(b.event_type) || a.severity.localeCompare(b.severity)
    ));
    setNotice("Point rule added to the unsaved settings.");
    setError("");
  }

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/runner-performance", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tiers: tiers.map((tier) => ({
            tierKey: tier.tier_key,
            pointsRequired: tier.points_required,
            maximumCancellationRate: Number(tier.maximum_cancellation_rate),
            isActive: tier.is_active,
            purpose: tier.purpose,
            benefits: tier.benefits,
            minimumAcceptanceScore: tier.minimum_acceptance_score === "" ? null : tier.minimum_acceptance_score === null ? null : Number(tier.minimum_acceptance_score),
            minimumRating: tier.minimum_rating === "" ? null : tier.minimum_rating === null ? null : Number(tier.minimum_rating),
            minimumCompletedErrands: tier.minimum_completed_errands === "" ? null : tier.minimum_completed_errands === null ? null : Number(tier.minimum_completed_errands),
            dispatchDistanceCreditMeters: Number(tier.dispatch_distance_credit_meters),
            supportPriority: Number(tier.support_priority),
            supportResponseTargetMinutes: tier.support_response_target_minutes === "" || tier.support_response_target_minutes === null ? null : Number(tier.support_response_target_minutes),
          })),
          pointRules: rules.map((rule) => ({
            eventType: rule.event_type,
            severity: rule.severity,
            label: rule.label,
            points: rule.points,
            qualificationThresholdPercent:
              rule.qualification_threshold_percent === null ||
              rule.qualification_threshold_percent === ""
                ? null
                : Number(rule.qualification_threshold_percent),
            isActive: rule.is_active,
          })),
        }),
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.error || "Performance settings could not be saved.");
      }
      setNotice("Runner performance settings saved.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Performance settings could not be saved.");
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
          <Link className="nav-item current" href="/admin/runner-performance" aria-current="page"><span className="nav-glyph">◆</span>Runner performance</Link>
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
          <nav className="breadcrumbs"><Link href="/admin">Admin</Link><span>/</span><strong>Runner performance</strong></nav>
          <div className="topbar-actions">
            <span className="account-pill"><i />Admin session</span>
            <button className="button ghost" type="button" onClick={logout}>Sign out</button>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <div className="page-heading">
            <div>
              <div className="section-kicker">RUNNER QUALITY</div>
              <h1>Performance settings</h1>
              <p>Configure point awards, tier thresholds, qualification limits and benefits. Each tier's limits and operational advantages are set here by Admin. Verified incidents can use separate point deductions by severity; an All-severity rule is the fallback.</p>
            </div>
            <div className="page-heading-actions">
              <button type="button" className="button ghost" onClick={() => void load()} disabled={loading}>Refresh</button>
              <button type="button" className="button" onClick={() => void save()} disabled={loading || saving}>{saving ? "Saving…" : "Save settings"}</button>
            </div>
          </div>

          {error ? <div className="alert error" role="alert">{error}</div> : null}
          {notice ? <div className="alert" role="status">{notice}</div> : null}

          <div className="view-stack">
            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h2>Runner acceptance scores</h2>
                  <p>Acceptance is a separate 100-point score. Only the latest 100 offer decisions count; system-withdrawn offers are excluded. This table also shows earned tiers and current-quarter progression.</p>
                </div>
                <span className="soft-count">{runnerMetrics.length} Runners</span>
              </div>
              {loading ? <p className="muted">Loading Runner acceptance scores…</p> : runnerMetrics.length === 0 ? (
                <p className="muted">No Runner accounts are available.</p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr>
                        <th align="left">Runner</th>
                        <th align="left">Status</th>
                        <th align="left">Current tier</th>
                        <th align="right">Quarter points / next tier</th>
                        <th align="right">Cancellation</th>
                        <th align="right">Accepted</th>
                        <th align="right">Declined</th>
                        <th align="right">Expired</th>
                        <th align="right">Decisions</th>
                        <th align="right">Acceptance score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runnerMetrics.map((metric) => (
                        <tr key={metric.runner_id}>
                          <td style={{ padding: "10px 8px" }}>{metric.runner_name}</td>
                          <td style={{ padding: "10px 8px", textTransform: "capitalize" }}>{metric.account_status.replaceAll("_", " ")}</td>
                          <td style={{ padding: "10px 8px", fontWeight: 700 }}>{metric.current_tier_label}</td>
                          <td align="right" style={{ padding: "10px 8px" }}>
                            {metric.performance_points.toLocaleString()} pts
                            <div style={{ color: "#64748B", fontSize: 11 }}>
                              {metric.current_tier_points !== null && Number(metric.current_tier_points) > 0
                                ? `Retain ${metric.current_tier_label}: ${Number(metric.current_tier_points).toLocaleString()} pts`
                                : `Current tier: ${metric.current_tier_label}`}
                            </div>
                            <div style={{ color: "#64748B", fontSize: 11 }}>
                              {metric.next_tier_label
                                ? metric.next_tier_points === null
                                  ? `${metric.next_tier_label}: threshold not configured`
                                  : `Target: ${Number(metric.next_tier_points).toLocaleString()} pts`
                                : "Highest active tier"}
                            </div>
                          </td>
                          <td align="right" style={{ padding: "10px 8px" }}>
                            {metric.cancellation_rate === null ? "—" : `${Number(metric.cancellation_rate).toFixed(1)}%`}
                            <div style={{ color: "#64748B", fontSize: 11 }}>{metric.cancellation_sample_size} outcomes</div>
                          </td>
                          <td align="right" style={{ padding: "10px 8px" }}>{metric.accepted_count}</td>
                          <td align="right" style={{ padding: "10px 8px" }}>{metric.declined_count}</td>
                          <td align="right" style={{ padding: "10px 8px" }}>{metric.expired_count}</td>
                          <td align="right" style={{ padding: "10px 8px" }}>{metric.decision_count}</td>
                          <td align="right" style={{ padding: "10px 8px", fontWeight: 700 }}>{metric.acceptance_score}/100</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div><h2>Tier thresholds and benefits</h2><p>One completed trip earns 100 points. Points accumulate during the three-month qualification period. Leave optional quality gates and benefits unset until SaMi defines them. Silver is the foundation tier; other tiers can be paused by Admin.</p></div>
              </div>
              {loading ? <p className="muted">Loading tiers…</p> : (
                <div style={{ display: "grid", gap: 12 }}>
                  {tiers.map((tier) => (
                    <div key={tier.tier_key} style={{ display: "grid", gap: 12, padding: 14, border: "1px solid #E2E8F0", borderRadius: 10 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <div><strong>{tier.label}</strong><div style={{ color: "#64748B", fontSize: 12 }}>Rank {tier.sort_order + 1}</div></div>
                        <label style={{ display: "flex", gap: 7, alignItems: "center", color: "#142B3A", fontSize: 13 }}>
                          <input type="checkbox" checked={tier.is_active} disabled={tier.sort_order === 0} onChange={(event) => updateTierActive(tier.tier_key, event.target.checked)} />
                          Available for promotion
                        </label>
                      </div>
                      <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                        Why this tier exists
                        <textarea value={tier.purpose || ""} maxLength={500} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, purpose: event.target.value } : item))} rows={2} style={{ ...fieldStyle, minHeight: 72 }} />
                      </label>
                      <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                        Benefits (one per line)
                        <textarea value={(tier.benefits || []).join("\n")} maxLength={1800} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, benefits: event.target.value.split("\n").map((value) => value.trim()).filter(Boolean) } : item))} rows={3} style={{ ...fieldStyle, minHeight: 88 }} placeholder="Only list benefits SaMi is ready to deliver." />
                      </label>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 10 }}>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Required quarterly points
                          <input type="number" min={0} step={1} value={tier.points_required ?? ""} disabled={tier.sort_order === 0} onChange={(event) => updateTier(tier.tier_key, event.target.value)} style={fieldStyle} placeholder="Not configured" />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Maximum cancellation rate (%)
                          <input type="number" min={0} max={100} step={0.1} value={tier.maximum_cancellation_rate} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, maximum_cancellation_rate: event.target.value } : item))} style={fieldStyle} />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Minimum acceptance score /100
                          <input type="number" min={0} max={100} step={1} value={tier.minimum_acceptance_score ?? ""} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, minimum_acceptance_score: event.target.value === "" ? null : Number(event.target.value) } : item))} style={fieldStyle} placeholder="Not configured" />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Minimum Runner rating /5
                          <input type="number" min={0} max={5} step={0.01} value={tier.minimum_rating ?? ""} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, minimum_rating: event.target.value === "" ? null : Number(event.target.value) } : item))} style={fieldStyle} placeholder="Not configured" />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Minimum completed trips in period
                          <input type="number" min={0} step={1} value={tier.minimum_completed_errands ?? ""} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, minimum_completed_errands: event.target.value === "" ? null : Number(event.target.value) } : item))} style={fieldStyle} placeholder="Not configured" />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Dispatch distance credit (metres)
                          <input type="number" min={0} max={2147483647} step={1} value={tier.dispatch_distance_credit_meters} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, dispatch_distance_credit_meters: Number(event.target.value) } : item))} style={fieldStyle} />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          Support priority (higher value = higher priority)
                          <input type="number" min={0} max={32767} step={1} value={tier.support_priority} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, support_priority: Number(event.target.value) } : item))} style={fieldStyle} />
                        </label>
                        <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>
                          First-response target (minutes)
                          <input type="number" min={1} max={2147483647} step={1} value={tier.support_response_target_minutes ?? ""} onChange={(event) => setTiers((current) => current.map((item) => item.tier_key === tier.tier_key ? { ...item, support_response_target_minutes: event.target.value === "" ? null : Number(event.target.value) } : item))} style={fieldStyle} placeholder="Not configured" />
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="surface-card">
              <div className="surface-heading"><div><h2>Point awards</h2><p>Set the points awarded or deducted for each supported Runner performance event. No value is applied until an active rule is saved.</p></div></div>
              {!rules.length ? <p className="muted">No point rules configured yet. Add the first rule below.</p> : (
                <div style={{ display: "grid", gap: 10 }}>
                  {rules.map((rule) => (
                    <div key={rule.event_type + ":" + rule.severity} style={{ display: "grid", gridTemplateColumns: "minmax(150px,1fr) minmax(110px,140px) minmax(130px,180px) minmax(100px,120px) minmax(110px,140px) 90px", gap: 12, alignItems: "center", padding: 12, border: "1px solid #E2E8F0", borderRadius: 10 }}>
                      <div><strong>{rule.label}</strong><div style={{ color: "#64748B", fontSize: 12 }}>{rule.event_type}</div></div>
                      <select
                        aria-label={"Severity for " + rule.event_type}
                        value={rule.severity}
                        disabled={!SEVERITY_EVENTS.has(rule.event_type)}
                        onChange={(event) => updateRule(rule.event_type, rule.severity, { severity: event.target.value as PointRule["severity"] })}
                        style={fieldStyle}
                      >
                        <option value="all">All / fallback</option>
                        <option value="minor">Minor</option>
                        <option value="moderate">Moderate</option>
                        <option value="serious">Serious</option>
                        <option value="critical">Critical</option>
                      </select>
                      <input aria-label={"Label for " + rule.event_type + " " + rule.severity} value={rule.label} onChange={(event) => updateRule(rule.event_type, rule.severity, { label: event.target.value })} style={fieldStyle} />
                      <input aria-label={"Points for " + rule.event_type + " " + rule.severity} type="number" step={1} value={rule.event_type === "errand_completed" ? 100 : rule.points} disabled={rule.event_type === "errand_completed"} onChange={(event) => updateRule(rule.event_type, rule.severity, { points: Number(event.target.value) })} style={fieldStyle} />
                      <input
                        aria-label={`Qualification threshold percentage for ${rule.event_type}`}
                        type="number"
                        min={0}
                        max={100}
                        step={0.1}
                        disabled={!QUALIFICATION_EVENTS.has(rule.event_type)}
                        value={rule.qualification_threshold_percent ?? ""}
                        onChange={(event) => updateRule(rule.event_type, rule.severity, {
                          qualification_threshold_percent: event.target.value === "" ? null : Number(event.target.value),
                        })}
                        placeholder="Threshold %"
                        style={fieldStyle}
                      />
                      <label style={{ display: "flex", gap: 7, alignItems: "center", color: "#142B3A", fontSize: 13 }}><input type="checkbox" checked={rule.event_type === "errand_completed" ? true : rule.is_active} disabled={rule.event_type === "errand_completed"} onChange={(event) => updateRule(rule.event_type, rule.severity, { is_active: event.target.checked })} /> {rule.event_type === "errand_completed" ? "Required" : "Active"}</label>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: "grid", gridTemplateColumns: "minmax(140px,1fr) minmax(110px,140px) minmax(140px,1fr) 110px 110px 90px auto", gap: 10, marginTop: 20, alignItems: "end" }}>
                <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>Event
                  <select value={newRule.eventType} onChange={(event) => {
                    const item = ALLOWED_EVENTS.find((entry) => entry.value === event.target.value);
                    setNewRule((current) => ({
                      ...current,
                      eventType: event.target.value,
                      severity: SEVERITY_EVENTS.has(event.target.value) ? current.severity : "all",
                      label: item?.label ?? current.label,
                    }));
                  }} style={fieldStyle}>
                    {ALLOWED_EVENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                </label>
                <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>Severity
                  <select
                    value={newRule.severity}
                    disabled={!SEVERITY_EVENTS.has(newRule.eventType)}
                    onChange={(event) => setNewRule((current) => ({ ...current, severity: event.target.value as PointRule["severity"] }))}
                    style={fieldStyle}
                  >
                    <option value="all">All / fallback</option>
                    <option value="minor">Minor</option>
                    <option value="moderate">Moderate</option>
                    <option value="serious">Serious</option>
                    <option value="critical">Critical</option>
                  </select>
                </label>
                <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>Rule label
                  <input value={newRule.label} onChange={(event) => setNewRule((current) => ({ ...current, label: event.target.value }))} style={fieldStyle} />
                </label>
                <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>Points (+ / −)
                  <input type="number" step={1} value={newRule.points} onChange={(event) => setNewRule((current) => ({ ...current, points: event.target.value }))} style={fieldStyle} />
                </label>
                <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#64748B" }}>Threshold %
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.1}
                    disabled={!QUALIFICATION_EVENTS.has(newRule.eventType)}
                    value={newRule.thresholdPercent}
                    onChange={(event) => setNewRule((current) => ({ ...current, thresholdPercent: event.target.value }))}
                    style={fieldStyle}
                  />
                </label>
                <label style={{ display: "flex", gap: 7, alignItems: "center", minHeight: 42, color: "#142B3A", fontSize: 13 }}><input type="checkbox" checked={newRule.isActive} onChange={(event) => setNewRule((current) => ({ ...current, isActive: event.target.checked }))} /> Active</label>
                <button type="button" className="button" onClick={addRule}>Add rule</button>
              </div>
            </section>
          </div>

          <footer className="app-footer"><span>SaMi Administration</span><span>Runner performance management</span></footer>
        </main>
      </div>
    </div>
  );
}
