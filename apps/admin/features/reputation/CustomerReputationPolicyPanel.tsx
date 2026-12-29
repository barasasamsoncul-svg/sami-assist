"use client";

import { useEffect, useState } from "react";

type RatingScore = 1 | 2 | 3 | 4 | 5;

type CustomerReputationPolicy = {
  ratingDeltas: Record<RatingScore, number>;
  cancellationDelta: number;
};

type PolicyResponse = {
  ok: boolean;
  error?: string;
  message?: string;
  storageReady?: boolean;
  policy?: {
    ratingDeltas: Record<RatingScore, number | string>;
    cancellationDelta: number | string;
  };
};

const INITIAL_POLICY: CustomerReputationPolicy = {
  ratingDeltas: {
    1: -0.2,
    2: -0.1,
    3: 0,
    4: 0.1,
    5: 0.2,
  },
  cancellationDelta: -0.1,
};

const fieldStyle = {
  width: "100%",
  minHeight: 44,
  padding: "10px 12px",
  border: "1px solid #CBD5E1",
  borderRadius: 9,
  background: "#FFFFFF",
  color: "#142B3A",
};

export default function CustomerReputationPolicyPanel() {
  const [policy, setPolicy] = useState<CustomerReputationPolicy>(INITIAL_POLICY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [storageReady, setStorageReady] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetch("/api/admin/customer-reputation-policy", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.assign("/admin/login");
          throw new Error("Administrator session expired.");
        }
        const data = (await response.json()) as PolicyResponse;
        if (!response.ok || !data.ok || !data.policy) {
          throw new Error(data.error || "Customer reputation settings could not be loaded.");
        }
        if (active) {
          setPolicy({
            ratingDeltas: {
              1: Number(data.policy.ratingDeltas[1]),
              2: Number(data.policy.ratingDeltas[2]),
              3: Number(data.policy.ratingDeltas[3]),
              4: Number(data.policy.ratingDeltas[4]),
              5: Number(data.policy.ratingDeltas[5]),
            },
            cancellationDelta: Number(data.policy.cancellationDelta),
          });
          setStorageReady(data.storageReady !== false);
        }
      })
      .catch((cause) => {
        if (active) {
          setError(cause instanceof Error
            ? cause.message
            : "Customer reputation settings could not be loaded.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/customer-reputation-policy", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ratingDeltas: policy.ratingDeltas,
          cancellationDelta: policy.cancellationDelta,
        }),
      });
      if (response.status === 401) {
        window.location.assign("/admin/login");
        return;
      }
      const data = (await response.json()) as PolicyResponse;
      if (!response.ok || !data.ok || !data.policy) {
        throw new Error(data.error || "Customer reputation settings could not be saved.");
      }
      setPolicy({
        ratingDeltas: {
          1: Number(data.policy.ratingDeltas[1]),
          2: Number(data.policy.ratingDeltas[2]),
          3: Number(data.policy.ratingDeltas[3]),
          4: Number(data.policy.ratingDeltas[4]),
          5: Number(data.policy.ratingDeltas[5]),
        },
        cancellationDelta: Number(data.policy.cancellationDelta),
      });
      setNotice(data.message || "Customer reputation policy saved.");
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : "Customer reputation settings could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  function updateRatingDelta(score: RatingScore, value: string) {
    setPolicy((current) => ({
      ...current,
      ratingDeltas: {
        ...current.ratingDeltas,
        [score]: value.trim() === "" ? 0 : Number(value),
      },
    }));
  }

  return (
    <section className="surface-card">
      <div className="surface-heading">
        <div>
          <h2>Customer rating and cancellation deductions</h2>
          <p>Set how each Customer star rating and a Customer-initiated cancellation changes the Customer's reputation score. These settings apply to future events; existing ledger entries are not recalculated.</p>
        </div>
        <button
          type="button"
          className="button"
          onClick={() => void save()}
          disabled={loading || saving || !storageReady}
        >
          {saving ? "Saving…" : "Save Customer policy"}
        </button>
      </div>

      {loading ? <p className="muted">Loading Customer reputation policy…</p> : null}
      {error ? <div className="alert error" role="alert">{error}</div> : null}
      {notice ? <div className="alert" role="status">{notice}</div> : null}
      {!storageReady ? (
        <div className="alert error" role="alert">
          Customer reputation policy storage is not ready. Apply the Runner database migration before saving these settings.
        </div>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12 }}>
        {([1, 2, 3, 4, 5] as const).map((score) => {
          const isNeutral = score === 3;
          const isDeduction = score < 3;
          return (
            <label key={score} style={{ display: "grid", gap: 6, color: "#475467", fontSize: 12 }}>
              <span style={{ fontWeight: 700, color: "#142B3A" }}>{score}-star rating adjustment</span>
              <input
                type="number"
                min={isDeduction ? -5 : 0}
                max={isDeduction ? 0 : 5}
                step={0.01}
                value={policy.ratingDeltas[score].toFixed(2)}
                disabled={loading || isNeutral}
                onChange={(event) => updateRatingDelta(score, event.target.value)}
                style={fieldStyle}
              />
              <span>{isNeutral ? "Three stars remain neutral." : isDeduction ? "A negative value deducts reputation." : "A positive value adds reputation."}</span>
            </label>
          );
        })}

        <label style={{ display: "grid", gap: 6, color: "#475467", fontSize: 12 }}>
          <span style={{ fontWeight: 700, color: "#142B3A" }}>Customer-initiated cancellation</span>
          <input
            type="number"
            min={-5}
            max={0}
            step={0.01}
            value={policy.cancellationDelta.toFixed(2)}
            disabled={loading}
            onChange={(event) => setPolicy((current) => ({
              ...current,
              cancellationDelta: event.target.value.trim() === "" ? 0 : Number(event.target.value),
            }))}
            style={fieldStyle}
          />
          <span>A negative value deducts reputation. Runner- and system-initiated cancellations are not included.</span>
        </label>
      </div>
    </section>
  );
}
