const express = require("express");
const pool = require("../db");
const verifyToken = require("../middleware/authMiddleware");
const {
  getWhatsAppStatus,
  getWhatsAppQr,
  reconnectWhatsApp,
  sendManagerWhatsApp
} = require("../whatsappService");

const router = express.Router();

const WHATSAPP_MANAGER_ROLES = new Set(["Manager", "Dispatcher"]);
const TICKET_AUDIENCES = new Set(["team", "engineer", "both"]);

function requireWhatsAppManager(req, res, next) {
  if (!WHATSAPP_MANAGER_ROLES.has(req.user?.role)) {
    return res.status(403).json({
      msg: "Only Managers and Dispatchers can manage WhatsApp"
    });
  }
  return next();
}

function displayNameFromEmail(email) {
  const localPart = String(email || "").split("@")[0];
  return localPart
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase()) || "Unassigned";
}

function formatIst(dateString) {
  if (!dateString) return "N/A";
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "N/A";
  return date.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour12: true,
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function phoneKey(phone) {
  return String(phone || "").replace(/\D/g, "");
}

function buildTicketMessage(ticket) {
  return (
    `🎟️ *Ticket Notification — SAI Automation*\n\n` +
    `🎫 Ticket No: *${ticket.TicketNo}*\n` +
    `🏢 Customer: *${ticket.CustomerName || "N/A"}*\n` +
    `📍 Site: *${ticket.SiteName || "N/A"}*\n` +
    `⚠️ Priority: *${ticket.priority || "N/A"}*\n` +
    `📊 Status: *${ticket.Status || "N/A"}*\n` +
    `👷 Engineer: *${displayNameFromEmail(ticket.AssignedTo)}*\n` +
    `🕒 Created: *${formatIst(ticket.CreatedTime)}* (IST)\n\n` +
    `📋 Issue:\n${ticket.IssueDetails || "N/A"}\n\n` +
    `🔐 View on dashboard:\nhttps://ticket.saiautomation.co.in`
  );
}

// Every response here is operational state; never cache it.
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.use(verifyToken, requireWhatsAppManager);

router.get("/status", (req, res) => {
  res.json(getWhatsAppStatus());
});

router.get("/qr", (req, res) => {
  const { qr, updatedAt, state } = getWhatsAppQr();

  if (!qr) {
    return res.status(404).json({
      msg: "No QR available right now. Click Reconnect to generate a new QR.",
      state
    });
  }

  return res.json({ qr, updatedAt });
});

router.post("/reconnect", async (req, res) => {
  try {
    const clearSession = req.body?.clearSession !== false;
    const status = await reconnectWhatsApp({ clearSession });

    return res.json({
      msg: clearSession
        ? "Session cleared. A new QR will appear in a few seconds."
        : "Reconnecting WhatsApp...",
      ...status
    });
  } catch (error) {
    console.error("WhatsApp reconnect route error:", error);
    return res.status(500).json({
      msg: "Failed to reconnect WhatsApp",
      error: error.message
    });
  }
});

// Re-send a specific ticket to the operational team over WhatsApp. This is
// intentionally an explicit action so a disconnect does not silently replay
// old notifications.
router.post("/resend-ticket", async (req, res) => {
  try {
    const ticketNo = String(req.body?.ticketNo || "").trim();
    const ticketId = req.body?.ticketId;
    const requestedAudience = String(req.body?.audience || "team").toLowerCase();
    const audience = TICKET_AUDIENCES.has(requestedAudience)
      ? requestedAudience
      : "team";

    if (!ticketNo && !ticketId) {
      return res.status(400).json({ msg: "Ticket No is required" });
    }

    const status = getWhatsAppStatus();
    if (!status.connected) {
      return res.status(409).json({
        msg: "WhatsApp is not connected. Scan the QR first, then resend the ticket.",
        state: status.state
      });
    }

    const columns = `"TicketID", "TicketNo", "CustomerName", "SiteName", "IssueDetails", "priority", "Status", "AssignedTo", "CreatedTime"`;

    let ticketResult;
    if (ticketNo) {
      ticketResult = await pool.query(
        `SELECT ${columns} FROM public."Tickets" WHERE "TicketNo" = $1 LIMIT 1`,
        [ticketNo]
      );
    } else {
      ticketResult = await pool.query(
        `SELECT ${columns} FROM public."Tickets" WHERE "TicketID" = $1 LIMIT 1`,
        [ticketId]
      );
    }

    // Allow a numeric value in ticketNo to fall back to the internal ID.
    if (!ticketResult.rows.length && ticketNo && /^\d+$/.test(ticketNo)) {
      ticketResult = await pool.query(
        `SELECT ${columns} FROM public."Tickets" WHERE "TicketID" = $1 LIMIT 1`,
        [Number(ticketNo)]
      );
    }

    if (!ticketResult.rows.length) {
      return res.status(404).json({ msg: `Ticket ${ticketNo || ticketId} not found` });
    }

    const ticket = ticketResult.rows[0];
    const recipients = [];

    if (audience === "team" || audience === "both") {
      const dispatcherResult = await pool.query(
        `SELECT "Email", "Phone" FROM public."Users"
         WHERE "Role" = 'Dispatcher'
           AND "Phone" IS NOT NULL
           AND btrim("Phone") <> ''`
      );
      recipients.push(...dispatcherResult.rows);
    }

    if (audience === "engineer" || audience === "both") {
      const engineerResult = await pool.query(
        `SELECT "Email", "Phone" FROM public."Users"
         WHERE lower(btrim("Email")) = lower(btrim($1))
           AND "Phone" IS NOT NULL
           AND btrim("Phone") <> ''
         LIMIT 1`,
        [ticket.AssignedTo || ""]
      );
      recipients.push(...engineerResult.rows);
    }

    // A person may be both the assigned engineer and a dispatcher.
    const uniqueRecipients = [];
    const seenPhones = new Set();
    for (const recipient of recipients) {
      const key = phoneKey(recipient.Phone);
      if (!key || seenPhones.has(key)) continue;
      seenPhones.add(key);
      uniqueRecipients.push(recipient);
    }

    if (!uniqueRecipients.length) {
      return res.status(404).json({
        msg: "No WhatsApp phone numbers found for the selected audience"
      });
    }

    const message = buildTicketMessage(ticket);
    const results = await Promise.all(
      uniqueRecipients.map(async (recipient) => {
        const delivery = await sendManagerWhatsApp(recipient.Phone, message);
        return {
          email: recipient.Email,
          sent: delivery.sent,
          reason: delivery.reason || null
        };
      })
    );

    const sent = results.filter((entry) => entry.sent).length;
    const failed = results.length - sent;

    return res.status(sent ? 200 : 502).json({
      msg: sent
        ? `Ticket ${ticket.TicketNo} sent to ${sent} WhatsApp recipient${sent === 1 ? "" : "s"}`
        : `Could not deliver ticket ${ticket.TicketNo} on WhatsApp`,
      ticketNo: ticket.TicketNo,
      audience,
      sent,
      failed,
      results
    });
  } catch (error) {
    console.error("Resend ticket WhatsApp error:", error);
    return res.status(500).json({
      msg: "Failed to resend the ticket notification",
      error: error.message
    });
  }
});

module.exports = router;
