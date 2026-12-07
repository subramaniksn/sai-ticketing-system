const makeWASocket = require("@whiskeysockets/baileys").default;
const {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion
} = require("@whiskeysockets/baileys");

const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const qrcodeTerminal = require("qrcode-terminal");

const AUTH_DIR = path.join(__dirname, "auth_info_baileys");
const RECONNECT_DELAY_MS = 5000;

// WhatsApp rejects outdated Web client versions with status 405
// ("client_too_old"). The version bundled with Baileys 7.0.0-rc14
// (2.3000.1043857760) was retired on 2026-12-05, so we resolve a current one
// instead of relying on the bundled default.
const BAILEYS_VERSION_URL =
  "https://raw.githubusercontent.com/WhiskeySockets/Baileys/master/packages/baileys/src/Defaults/baileys-version.json";
const FALLBACK_WA_VERSION = [2, 3000, 1057620564];
const VERSION_CACHE_MS = 6 * 60 * 60 * 1000;

let waVersionCache = null;
// Set after a 405 so the next attempt prefers the live version from WhatsApp
// over the curated one, in case the curated value is what got rejected.
let preferLiveVersion = false;

let sock = null;
let isWhatsAppReady = false;
let connectionStarting = false;

// "idle" | "starting" | "qr" | "connected" | "reconnecting" | "logged-out" | "error"
let connectionState = "idle";
let latestQr = null;
let latestQrDataUrl = null;
let latestQrAt = null;
let connectedAt = null;
let lastError = null;

let reconnectTimer = null;
// After a definitive logout we clear the dead session and try once to get a
// fresh QR. If that fails again we stop and wait for a manual reconnect.
let autoRecoveryAttempted = false;

function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");

  if (!digits) return "";

  // Indian 10-digit number
  if (digits.length === 10) {
    return `91${digits}`;
  }

  // Already has country code
  return digits;
}

function isConfigured() {
  return true;
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(callback, delay = RECONNECT_DELAY_MS) {
  clearReconnectTimer();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    callback().catch((error) => {
      console.error("WhatsApp reconnect error:", error.message);
    });
  }, delay);
}

function resetQr() {
  latestQr = null;
  latestQrDataUrl = null;
  latestQrAt = null;
}

function publishQr(qr) {
  latestQr = qr;
  latestQrAt = new Date().toISOString();
  latestQrDataUrl = null;
  connectionState = "qr";

  console.log("\n========================================");
  console.log("       SAI WHATSAPP QR CODE");
  console.log("========================================\n");

  qrcodeTerminal.generate(qr, { small: true });

  console.log("\n========================================");
  console.log("Scan using WhatsApp > Linked Devices");
  console.log("========================================\n");

  // The browser needs an image, not the raw QR payload. Keep the terminal
  // output above for anyone tailing logs on the server.
  QRCode.toDataURL(qr, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 360
  })
    .then((dataUrl) => {
      if (latestQr === qr) {
        latestQrDataUrl = dataUrl;
      }
    })
    .catch((error) => {
      console.error("Failed to render WhatsApp QR:", error.message);
    });
}

async function clearAuthState() {
  await fs.promises.rm(AUTH_DIR, { recursive: true, force: true });
}

async function stopSocket() {
  const oldSocket = sock;
  sock = null;

  if (!oldSocket) return;

  try {
    oldSocket.ev.removeAllListeners("connection.update");
    oldSocket.ev.removeAllListeners("creds.update");
  } catch (error) {
    // Listener cleanup is best-effort.
  }

  try {
    oldSocket.end(undefined);
  } catch (error) {
    console.error("WhatsApp socket close error:", error.message);
  }
}

function isValidWebVersion(version) {
  return (
    Array.isArray(version) &&
    version.length === 3 &&
    version.every((part) => Number.isInteger(part) && part > 0)
  );
}

async function fetchBaileysRepoVersion() {
  if (typeof fetch !== "function") {
    throw new Error("global fetch is unavailable on this Node version");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(BAILEYS_VERSION_URL, {
      signal: controller.signal,
      headers: { accept: "application/json" }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const body = await response.json();
    return body.version;
  } finally {
    clearTimeout(timer);
  }
}

// Resolve a WhatsApp Web version that WhatsApp will accept. Maintainers'
// curated value wins; the live sw.js value is the next best guess.
async function resolveWaWebVersion({ force = false } = {}) {
  if (
    !force &&
    waVersionCache &&
    Date.now() - waVersionCache.at < VERSION_CACHE_MS
  ) {
    return waVersionCache.version;
  }

  const curatedSources = [
    ["Baileys repo", fetchBaileysRepoVersion],
    ["live WhatsApp Web", async () => (await fetchLatestWaWebVersion({})).version],
    ["installed Baileys", async () => (await fetchLatestBaileysVersion()).version]
  ];

  const sources = preferLiveVersion
    ? [
        ["live WhatsApp Web", async () => (await fetchLatestWaWebVersion({})).version],
        ...curatedSources
      ]
    : curatedSources;

  for (const [source, load] of sources) {
    try {
      const version = await load();

      if (isValidWebVersion(version)) {
        waVersionCache = { version, at: Date.now(), source };
        console.log(
          `📱 WhatsApp Web version: ${version.join(".")} (${source})`
        );
        return version;
      }

      console.warn(`Ignoring invalid WhatsApp version from ${source}`);
    } catch (error) {
      console.warn(
        `Could not resolve WhatsApp version from ${source}: ${error.message}`
      );
    }
  }

  console.warn(
    `⚠️ Using built-in WhatsApp Web version ${FALLBACK_WA_VERSION.join(".")}`
  );
  waVersionCache = { version: FALLBACK_WA_VERSION, at: Date.now(), source: "built-in" };
  return FALLBACK_WA_VERSION;
}

async function startWhatsApp({ fresh = false } = {}) {
  if (connectionStarting) {
    return getWhatsAppStatus();
  }

  connectionStarting = true;
  connectionState = "starting";
  lastError = null;

  try {
    if (fresh) {
      await clearAuthState();
      console.log("WhatsApp session cleared — a new QR will be generated.");
    }

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const version = await resolveWaWebVersion();

    const newSocket = makeWASocket({
      auth: state,
      version,
      printQRInTerminal: false,
      browser: ["SAI Ticketing System", "Chrome", "1.0.0"]
    });
    sock = newSocket;

    newSocket.ev.on("creds.update", saveCreds);

    newSocket.ev.on("connection.update", async (update) => {
      // Ignore events from a socket that has already been replaced.
      if (sock !== newSocket) return;

      const {
        connection,
        lastDisconnect,
        qr
      } = update;

      if (qr) {
        publishQr(qr);
      }

      if (connection === "open") {
        isWhatsAppReady = true;
        connectionStarting = false;
        connectionState = "connected";
        connectedAt = new Date().toISOString();
        lastError = null;
        autoRecoveryAttempted = false;
        preferLiveVersion = false;
        resetQr();

        console.log("========================================");
        console.log("✅ WhatsApp connected successfully");
        console.log("========================================");
      }

      if (connection === "close") {
        isWhatsAppReady = false;
        connectionStarting = false;
        connectedAt = null;

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;
        lastError =
          lastDisconnect?.error?.message ||
          `Connection closed (${statusCode || "unknown"})`;

        if (statusCode === 405) {
          // WhatsApp rejected the advertised Web client version as too old.
          // Drop the cached version so the next attempt resolves a fresh one.
          waVersionCache = null;
          preferLiveVersion = true;
          console.error(
            "❌ WhatsApp rejected the Web client version (405 client_too_old). " +
              "A newer version will be resolved on the next attempt."
          );
        } else {
          console.error(
            "❌ WhatsApp connection closed:",
            statusCode || "unknown"
          );
        }

        if (statusCode === DisconnectReason.loggedOut) {
          resetQr();
          connectionState = "logged-out";

          console.error(
            "⚠️ WhatsApp logged out. A new QR scan is required."
          );

          if (!autoRecoveryAttempted) {
            autoRecoveryAttempted = true;
            console.log(
              "🔄 Clearing the logged-out session and generating a fresh QR..."
            );
            scheduleReconnect(
              () => reconnectWhatsApp({ clearSession: true }),
              2000
            );
          } else {
            console.error(
              "⚠️ Automatic QR recovery already attempted. Use Reconnect to try again."
            );
          }
          return;
        }

        connectionState = "reconnecting";
        console.log("🔄 Reconnecting WhatsApp in 5 seconds...");

        scheduleReconnect(() => startWhatsApp());
      }
    });

    return getWhatsAppStatus();
  } catch (error) {
    connectionStarting = false;
    isWhatsAppReady = false;
    connectionState = "error";
    lastError = error.message;

    console.error(
      "❌ WhatsApp startup error:",
      error
    );

    scheduleReconnect(() => startWhatsApp());
    return getWhatsAppStatus();
  }
}

async function reconnectWhatsApp({ clearSession = true } = {}) {
  clearReconnectTimer();

  // Force stop the old socket before touching the auth folder.
  connectionStarting = false;
  await stopSocket();

  isWhatsAppReady = false;
  connectedAt = null;
  lastError = null;
  resetQr();
  connectionState = "starting";

  if (clearSession) {
    try {
      await clearAuthState();
    } catch (error) {
      connectionState = "error";
      lastError = `Could not clear WhatsApp session: ${error.message}`;
      console.error("❌ Failed to clear WhatsApp session:", error);
      return getWhatsAppStatus();
    }
  }

  return startWhatsApp();
}

function getWhatsAppStatus() {
  return {
    connected: isWhatsAppReady,
    state: connectionState,
    hasQr: Boolean(latestQrDataUrl),
    qrUpdatedAt: latestQrAt,
    connectedAt,
    lastError
  };
}

function getWhatsAppQr() {
  return {
    qr: latestQrDataUrl,
    updatedAt: latestQrAt,
    state: connectionState
  };
}

async function sendManagerWhatsApp(phone, message) {
  const recipient = normalizePhone(phone);

  if (!recipient) {
    return {
      sent: false,
      reason: "no-phone"
    };
  }

  if (!isWhatsAppReady || !sock) {
    console.warn(
      `⚠️ WhatsApp not ready — message skipped for ${recipient}`
    );

    return {
      sent: false,
      reason: "whatsapp-not-ready"
    };
  }

  try {
    const jid = `${recipient}@s.whatsapp.net`;

    await sock.sendMessage(jid, {
      text: String(message || "")
    });

    console.log(
      `✅ WhatsApp sent → ${recipient}`
    );

    return {
      sent: true
    };

  } catch (error) {
    console.error(
      `❌ WhatsApp send failed → ${recipient}`,
      error
    );

    return {
      sent: false,
      reason: "send-error",
      error: error.message
    };
  }
}

// Start WhatsApp when backend starts
startWhatsApp().catch((error) => {
  console.error(
    "❌ WhatsApp initialization failed:",
    error
  );
});

module.exports = {
  isConfigured,
  sendManagerWhatsApp,
  startWhatsApp,
  reconnectWhatsApp,
  getWhatsAppStatus,
  getWhatsAppQr
};
