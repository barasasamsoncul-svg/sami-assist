
import Link from "next/link";

import Brand from "@/components/Brand";

type AdminDashboardProps = {
  user: {
    full_name: string;
    email: string;
  };
};

function getInitials(fullName: string): string {
  return fullName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export default function AdminDashboard({ user }: AdminDashboardProps) {
  const initials = getInitials(user.full_name);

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
          <Link
            className="nav-item current"
            href="/admin"
            aria-current="page"
          >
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
          <Link className="nav-item" href="/admin/customer-identity">
            <span className="nav-glyph" aria-hidden="true">▣</span>
            <span>Customer identity</span>
          </Link>

          <Link className="nav-item" href="/admin/runner-vehicle-changes">
            <span className="nav-glyph" aria-hidden="true">◈</span>
            <span>Vehicle changes</span>
          </Link>
          <Link className="nav-item" href="/admin/transport-pricing">
            <span className="nav-glyph" aria-hidden="true">🚚</span>
            <span>Transport pricing</span>
          </Link>
         <Link
          className="nav-item"
          href="/admin/customer-rating-reasons"
        >
          <span className="nav-glyph" aria-hidden="true">★</span>
          <span>Customer rating reasons</span>
        </Link>
          <Link className="nav-item" href="/admin/runner-performance">
            <span className="nav-glyph" aria-hidden="true">◆</span>
            <span>Runner performance</span>
          </Link>

          <Link className="nav-item" href="/admin/reputation">
            <span className="nav-glyph" aria-hidden="true">!</span>
            <span>Reputation and deductions</span>
          </Link>

          <div className="workspace-label">ACCOUNT</div>

          <Link className="nav-item" href="/admin/security">
            <span className="nav-glyph" aria-hidden="true">⚙</span>
            <span>Security settings</span>
          </Link>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-profile">
            <div className="avatar" aria-hidden="true">
              {initials}
            </div>

            <div className="sidebar-profile-copy">
              <b>{user.full_name}</b>
              <small>Administrator</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <strong>Admin</strong>
            <span aria-hidden="true">/</span>
            <span aria-current="page">Overview</span>
          </nav>

          <div className="topbar-actions">
            <span className="account-pill">
              <i aria-hidden="true" />
              Administrator session
            </span>
          </div>
        </header>

        <main id="main-content" className="page-content">
          <section className="welcome-banner">
            <div className="welcome-copy">
              <span className="welcome-badge">
                SAMI ADMINISTRATION
              </span>

              <h1>Welcome back, {user.full_name}.</h1>

              <p>
                Your central workspace for overseeing SaMi operations,
                managing people and maintaining service quality.
              </p>

              <Link
                className="button button-large"
                href="/admin/runner-applications"
              >
                Review Runner applications
                <span aria-hidden="true">→</span>
              </Link>
            </div>

            <div className="welcome-ornament" aria-hidden="true">
              <div className="ornament-circle one">S</div>
              <div className="ornament-circle two">A</div>
              <div className="ornament-line" />
              <div className="ornament-chip">
                <b>SaMi</b> Operations
              </div>
            </div>
          </section>

          <div className="page-heading page-heading-spaced">
            <div>
              <div className="section-kicker">MANAGEMENT</div>

              <h2>Your workspace</h2>

              <p>
                Access the operational areas assigned to your
                administrator account.
              </p>
            </div>
          </div>

          <div className="view-stack">
            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h3>Errand operations</h3>
                  <p>
                    Review new Customer requests and assign them to an eligible Runner.
                  </p>
                </div>

                <span className="soft-count" aria-hidden="true">
                  01
                </span>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">
                  ↗
                </div>

                <div className="attention-copy">
                  <b>Customer errands</b>
                  <small>
                    View incoming requests, check Runner availability and send a single Runner offer.
                  </small>
                </div>

                <Link
                  className="button ghost"
                  href="/admin/errands"
                  aria-label="Open customer errands"
                >
                  Open
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h3>Runner management</h3>
                  <p>
                    Manage Runner onboarding, verification and vehicle changes.
                  </p>
                </div>

                <span className="soft-count" aria-hidden="true">
                  02
                </span>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">
                  ♙
                </div>

                <div className="attention-copy">
                  <b>Runner applications</b>
                  <small>
                    Review registrations, submitted documents and verification records.
                  </small>
                </div>

                <Link
                  className="button ghost"
                  href="/admin/runner-applications"
                  aria-label="Open Runner applications"
                >
                  Open
                  <span aria-hidden="true">→</span>
                </Link>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">
                  ▣
                </div>

                <div className="attention-copy">
                  <b>Customer identity verification</b>
                  <small>
                    Review Customer National ID and Passport submissions and record verification decisions.
                  </small>
                </div>

                <Link
                  className="button ghost"
                  href="/admin/customer-identity"
                  aria-label="Open Customer identity verification"
                >
                  Open
                  <span aria-hidden="true">→</span>
                </Link>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">
                  ◈
                </div>

                <div className="attention-copy">
                  <b>Vehicle changes</b>
                  <small>
                    Review replacement vehicles, verify documents and approve vehicle activation.
                  </small>
                </div>

                <Link
                  className="button ghost"
                  href="/admin/runner-vehicle-changes"
                  aria-label="Open vehicle replacement requests"
                >
                  Open
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            </section>
               
            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h3>Reputation and Runner performance</h3>
                  <p>Manage Customer and Runner reputation deductions, verified-issue severity rules, Runner point rules, tier thresholds and benefits.</p>
                </div>
                <span className="soft-count" aria-hidden="true">03</span>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">!</div>
                <div className="attention-copy">
                  <b>Reputation and deductions</b>
                  <small>Set Customer rating and cancellation adjustments, verified-issue deductions, and review each account's reputation ledger.</small>
                </div>
                <Link className="button ghost" href="/admin/reputation" aria-label="Open reputation and deductions">
                  Open <span aria-hidden="true">→</span>
                </Link>
              </div>

              <div className="attention-row">
                <div className="attention-mark blue" aria-hidden="true">◆</div>
                <div className="attention-copy">
                  <b>Runner performance</b>
                  <small>Configure Runner point awards and deductions, quarterly tier thresholds, qualification requirements and tier benefits.</small>
                </div>
                <Link className="button ghost" href="/admin/runner-performance" aria-label="Open Runner performance settings">
                  Open <span aria-hidden="true">→</span>
                </Link>
              </div>
            </section>

            <section className="surface-card">
              <div className="surface-heading">
                <div>
                  <h3>Administrator account</h3>
                  <p>Currently authenticated administrator.</p>
                </div>
              </div>

              <div className="detail-info-grid">
                <div>
                  <small>Administrator</small>
                  <b>{user.full_name}</b>
                </div>

                <div>
                  <small>Email address</small>
                  <b>{user.email}</b>
                </div>

                <div>
                  <small>Access level</small>
                  <b>Administrator</b>
                </div>

                <div>
                  <small>Session</small>
                  <b>Authenticated</b>
                </div>
              </div>

              <div className="mt-5">
                <Link className="button ghost" href="/admin/security">
                  Manage account security
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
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
