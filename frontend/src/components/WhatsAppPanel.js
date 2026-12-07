import { useCallback, useEffect, useRef, useState } from "react";
import API from "../api";

const STATE_LABELS = {
  idle: "Not started",
  starting: "Starting…",
  qr: "Waiting for QR scan",
  connected: "Connected",
  reconnecting: "Reconnecting…",
  "logged-out": "Disconnected — re-link required",
  error: "Connection error"
};

const STATE_COLORS = {
  idle: "#94a3b8",
  starting: "#f59e0b",
  qr: "#f59e0b",
  connected: "#16a34a",
  reconnecting: "#f59e0b",
  "logged-out": "#dc2626",
  error: "#dc2626"
};

const styles = {
  bar: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
    background: "white",
    border: "1px solid #e2e8f0",
    borderRadius: "12px",
    padding: "12px 16px",
    marginBottom: "20px",
    boxShadow: "0 4px 14px rgba(0,0,0,0.05)"
  },
  barLeft: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap"
  },
  dot: {
    width: "10px",
    height: "10px",
    borderRadius: "50%",
    display: "inline-block",
    flexShrink: 0
  },
  card: {
    background: "white",
    border: "2px solid #e2e8f0",
    borderRadius: "16px",
    padding: "20px",
    marginBottom: "24px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.07)"
  },
  headerRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
    marginBottom: "12px"
  },
  title: {
    margin: 0,
    fontSize: "20px",
    fontWeight: 800,
    color: "#1e293b"
  },
  statusRow: {
    display: "flex",
    gap: "10px",
    alignItems: "center",
    flexWrap: "wrap",
    marginBottom: "14px"
  },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "7px",
    padding: "6px 12px",
    borderRadius: "999px",
    fontSize: "13px",
    fontWeight: 700
  },
  muted: {
    color: "#64748b",
    fontSize: "13px"
  },
  primaryBtn: {
    padding: "10px 18px",
    border: "none",
    borderRadius: "9px",
    background: "#1976d2",
    color: "white",
    fontWeight: 700,
    cursor: "pointer"
  },
  secondaryBtn: {
    padding: "9px 16px",
    border: "1px solid #cbd5e1",
    borderRadius: "9px",
    background: "white",
    color: "#334155",
    fontWeight: 700,
    cursor: "pointer"
  },
  dangerBtn: {
    padding: "10px 18px",
    border: "none",
    borderRadius: "9px",
    background: "#dc2626",
    color: "white",
    fontWeight: 700,
    cursor: "pointer"
  },
  qrWrap: {
    display: "flex",
    gap: "20px",
    alignItems: "center",
    flexWrap: "wrap",
    background: "#f8fafc",
    border: "1px dashed #cbd5e1",
    borderRadius: "12px",
    padding: "16px",
    marginBottom: "16px"
  },
  qrImage: {
    width: "230px",
    height: "230px",
    background: "white",
    border: "1px solid #e2e8f0",
    borderRadius: "10px",
    padding: "8px"
  },
  qrText: {
    maxWidth: "360px",
    color: "#334155",
    fontSize: "14px",
    lineHeight: 1.6
  },
  form: {
    borderTop: "1px solid #e2e8f0",
    marginTop: "16px",
    paddingTop: "16px",
    display: "grid",
    gap: "10px"
  },
  formRow: {
    display: "flex",
    gap: "10px",
    flexWrap: "wrap",
    alignItems: "end"
  },
  label: {
    display: "grid",
    gap: "6px",
    fontSize: "13px",
    fontWeight: 700,
    color: "#475569"
  },
  input: {
    padding: "10px 12px",
    border: "2px solid #e2e8f0",
    borderRadius: "9px",
    fontSize: "14px",
    outline: "none",
    minWidth: "220px"
  },
  select: {
    padding: "10px 12px",
    border: "2px solid #e2e8f0",
    borderRadius: "9px",
    fontSize: "14px",
    background: "white",
    outline: "none"
  },
  notice: {
    padding: "10px 14px",
    borderRadius: "9px",
    fontSize: "14px",
    fontWeight: 600
  }
};

function noticeStyle(kind) {
  if (kind === "success") return { background: "#ecfdf5", color: "#047857", border: "1px solid #a7f3d0" };
  if (kind === "error") return { background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca" };
  if (kind === "warning") return { background: "#fffbeb", color: "#b45309", border: "1px solid #fde68a" };
  return { background: "#eff6ff", color: "#1d4ed8", border: "1px solid #bfdbfe" };
}

export default function WhatsAppPanel() {
  const [status, setStatus] = useState({ connected: false, state: "starting" });
  const [qr, setQr] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeKind, setNoticeKind] = useState("info");
  const [ticketNo, setTicketNo] = useState("");
  const [audience, setAudience] = useState("team");
  const [resending, setResending] = useState(false);

  const lastQrAt = useRef(null);
  const didAutoOpen = useRef(false);

  const loadStatus = useCallback(async () => {
    try {
      const { data } = await API.get("/whatsapp/status");
      const nextStatus = data || { connected: false, state: "error" };
      setStatus(nextStatus);

      if (!didAutoOpen.current && nextStatus.state !== "connected" && nextStatus.state !== "idle") {
        didAutoOpen.current = true;
        setOpen(true);
      }

      if (nextStatus.hasQr) {
        if (lastQrAt.current !== nextStatus.qrUpdatedAt) {
          const qrResponse = await API.get("/whatsapp/qr");
          lastQrAt.current = qrResponse.data.updatedAt;
          setQr(qrResponse.data.qr);
        }
      } else {
        lastQrAt.current = null;
        setQr(null);
      }
    } catch (error) {
      setStatus({
        connected: false,
        state: "error",
        lastError: error.response?.data?.msg || error.message
      });
    }
  }, []);

  useEffect(() => {
    loadStatus();
    const timer = window.setInterval(loadStatus, 5000);
    return () => window.clearInterval(timer);
  }, [loadStatus]);

  const handleReconnect = async () => {
    const confirmed = window.confirm(
      "This clears the current WhatsApp session and generates a new QR. Continue?"
    );
    if (!confirmed) return;

    setBusy(true);
    setNotice("");
    setQr(null);
    lastQrAt.current = null;

    try {
      const { data } = await API.post("/whatsapp/reconnect", { clearSession: true });
      setNoticeKind("info");
      setNotice(data.msg || "Reconnecting WhatsApp…");
      await loadStatus();
    } catch (error) {
      setNoticeKind("error");
      setNotice(error.response?.data?.msg || error.message || "Reconnect failed");
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async (event) => {
    event.preventDefault();
    const value = ticketNo.trim();

    if (!value) {
      setNoticeKind("error");
      setNotice("Enter a Ticket No to resend.");
      return;
    }

    setResending(true);
    setNotice("");

    try {
      const { data } = await API.post("/whatsapp/resend-ticket", {
        ticketNo: value,
        audience
      });
      setNoticeKind(data.failed ? "warning" : "success");
      setNotice(data.msg || "Ticket notification sent.");
    } catch (error) {
      const data = error.response?.data;
      setNoticeKind("error");
      setNotice(data?.msg || error.message || "Could not resend the ticket.");
    } finally {
      setResending(false);
    }
  };

  const state = status.state || "idle";
  const label = STATE_LABELS[state] || state;
  const color = STATE_COLORS[state] || "#94a3b8";

  if (!open) {
    return (
      <div style={styles.bar}>
        <div style={styles.barLeft}>
          <span style={{ ...styles.dot, background: color }} />
          <strong style={{ color: "#1e293b" }}>📱 WhatsApp</strong>
          <span style={{ color: "#64748b", fontSize: "14px" }}>{label}</span>
        </div>
        <button type="button" onClick={() => setOpen(true)} style={styles.secondaryBtn}>
          Manage
        </button>
      </div>
    );
  }

  return (
    <div style={styles.card}>
      <div style={styles.headerRow}>
        <h2 style={styles.title}>📱 WhatsApp Connection</h2>
        <button type="button" onClick={() => setOpen(false)} style={styles.secondaryBtn}>
          Collapse
        </button>
      </div>

      <div style={styles.statusRow}>
        <span style={{ ...styles.badge, color, background: `${color}18` }}>
          <span style={{ ...styles.dot, background: color }} />
          {label}
        </span>
        {status.connectedAt && (
          <span style={styles.muted}>
            Connected since {new Date(status.connectedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
          </span>
        )}
        {status.lastError && !status.connected && (
          <span style={{ ...styles.muted, color: "#b91c1c" }}>{status.lastError}</span>
        )}
      </div>

      {state === "connected" && (
        <p style={{ ...styles.muted, marginTop: 0 }}>
          WhatsApp is linked. Ticket notifications and reminders will be delivered.
        </p>
      )}

      {state !== "connected" && (
        <p style={{ ...styles.muted, marginTop: 0 }}>
          If the linked phone removed this device or WhatsApp logged out, clear the old
          session and scan the new QR from <strong>WhatsApp → Linked devices → Link a device</strong>.
        </p>
      )}

      {qr && (
        <div style={styles.qrWrap}>
          <img src={qr} alt="WhatsApp QR code" style={styles.qrImage} />
          <div style={styles.qrText}>
            <strong>Scan this QR to reconnect WhatsApp.</strong>
            <br />
            The code refreshes automatically. Open WhatsApp on the ticketing phone, go to
            Linked devices, and scan the code. This page updates every few seconds.
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={handleReconnect}
          disabled={busy}
          style={{ ...styles.dangerBtn, opacity: busy ? 0.6 : 1, cursor: busy ? "wait" : "pointer" }}
        >
          {busy ? "⏳ Reconnecting…" : "🔄 Reconnect / Generate New QR"}
        </button>
      </div>

      <form onSubmit={handleResend} style={styles.form}>
        <div>
          <strong style={{ color: "#1e293b" }}>Resend a ticket notification</strong>
          <div style={styles.muted}>
            Use this after reconnecting to send a specific ticket to the team over WhatsApp.
          </div>
        </div>
        <div style={styles.formRow}>
          <label style={styles.label}>
            Ticket No
            <input
              type="text"
              value={ticketNo}
              onChange={(event) => setTicketNo(event.target.value)}
              placeholder="e.g. SAI-2026-0001"
              style={styles.input}
              disabled={!status.connected || resending}
            />
          </label>
          <label style={styles.label}>
            Send to
            <select
              value={audience}
              onChange={(event) => setAudience(event.target.value)}
              style={styles.select}
              disabled={!status.connected || resending}
            >
              <option value="team">Team (Dispatchers)</option>
              <option value="engineer">Assigned Engineer</option>
              <option value="both">Team + Engineer</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={!status.connected || resending}
            style={{
              ...styles.primaryBtn,
              opacity: !status.connected || resending ? 0.6 : 1,
              cursor: !status.connected || resending ? "not-allowed" : "pointer"
            }}
          >
            {resending ? "⏳ Sending…" : "📤 Send on WhatsApp"}
          </button>
        </div>
        {!status.connected && (
          <div style={{ ...styles.muted, color: "#b45309" }}>
            Reconnect WhatsApp first. Sending is disabled while disconnected.
          </div>
        )}
      </form>

      {notice && (
        <div style={{ ...styles.notice, ...noticeStyle(noticeKind), marginTop: "14px" }}>
          {notice}
        </div>
      )}
    </div>
  );
}
