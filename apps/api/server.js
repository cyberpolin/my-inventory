const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const express = require("express");
const { v2: cloudinary } = require("cloudinary");

loadEnvFile(path.join(__dirname, ".env"));

const PORT = Number(process.env.PORT || process.env.API_PORT || 4000);
const ALLOWED_WEB_ORIGINS = parseAllowedOrigins(process.env.WEB_ORIGIN);
const DEFAULT_WEB_ORIGIN = ALLOWED_WEB_ORIGINS[0] || "http://localhost:3000";
const API_PUBLIC_URL =
  process.env.API_PUBLIC_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`);
const DB_PATH = path.join(__dirname, "data", "db.json");
const CLOUDINARY_SYNC_ROOT = process.env.CLOUDINARY_SYNC_FOLDER || "myinv-sync";

const app = express();

app.use(express.json({ limit: "20mb" }));
app.use((request, response, next) => {
  const requestOrigin = request.headers.origin;
  const allowedOrigin =
    requestOrigin && ALLOWED_WEB_ORIGINS.includes(requestOrigin)
      ? requestOrigin
      : ALLOWED_WEB_ORIGINS[0] || "*";

  response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

  if (request.method === "OPTIONS") {
    response.status(204).end();
    return;
  }

  next();
});

let writeQueue = Promise.resolve();

function parseAllowedOrigins(rawValue) {
  return (rawValue || "http://localhost:3000")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function loadEnvFile(filePath) {
  try {
    const raw = require("node:fs").readFileSync(filePath, "utf8");

    for (const line of raw.split("\n")) {
      const trimmed = line.trim();

      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }

      const separatorIndex = trimmed.indexOf("=");

      if (separatorIndex === -1) {
        continue;
      }

      const key = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim();

      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // Local env file is optional.
  }
}

function createEmptyDb() {
  return {
    users: [],
    sessions: [],
    oauthStates: [],
    pendingPayments: [],
    logs: [],
  };
}

async function ensureDb() {
  await fs.mkdir(path.dirname(DB_PATH), { recursive: true });

  try {
    await fs.access(DB_PATH);
  } catch {
    await fs.writeFile(DB_PATH, JSON.stringify(createEmptyDb(), null, 2));
  }
}

async function readDb() {
  await ensureDb();
  const raw = await fs.readFile(DB_PATH, "utf8");

  try {
    const parsed = JSON.parse(raw);
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      oauthStates: Array.isArray(parsed.oauthStates) ? parsed.oauthStates : [],
      pendingPayments: Array.isArray(parsed.pendingPayments) ? parsed.pendingPayments : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    };
  } catch {
    return createEmptyDb();
  }
}

async function writeDb(nextDb) {
  writeQueue = writeQueue.then(() =>
    fs.writeFile(DB_PATH, JSON.stringify(nextDb, null, 2)),
  );

  return writeQueue;
}

async function mutateDb(mutator) {
  const currentDb = await readDb();
  const nextDb = await mutator(currentDb);
  await writeDb(nextDb);
  return nextDb;
}

function nowIso() {
  return new Date().toISOString();
}

function createId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sanitizeFolderSegment(value) {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "user";
}

function requireCloudinaryConfig() {
  const requiredEnv = [
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
  ];

  for (const key of requiredEnv) {
    if (!process.env[key]) {
      throw new Error(`Missing env var: ${key}`);
    }
  }

  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

function requireGoogleConfig() {
  const requiredEnv = [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
  ];

  for (const key of requiredEnv) {
    if (!process.env[key]) {
      throw new Error(`Missing env var: ${key}`);
    }
  }

  return {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri:
      process.env.GOOGLE_REDIRECT_URI ||
      `http://localhost:${PORT}/auth/google/callback`,
  };
}

function requirePayPalConfig() {
  const requiredEnv = [
    "PAYPAL_CLIENT_ID",
    "PAYPAL_CLIENT_SECRET",
  ];

  for (const key of requiredEnv) {
    if (!process.env[key]) {
      throw new Error(`Missing env var: ${key}`);
    }
  }

  const mode = process.env.PAYPAL_ENV === "live" ? "live" : "sandbox";

  return {
    clientId: process.env.PAYPAL_CLIENT_ID,
    clientSecret: process.env.PAYPAL_CLIENT_SECRET,
    mode,
    baseUrl: mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com",
  };
}

function createSessionForUser(db, user) {
  const timestamp = nowIso();
  const token = createId("sess");

  db.sessions = [
    {
      token,
      userId: user.id,
      createdAt: timestamp,
      lastSeenAt: timestamp,
    },
    ...db.sessions.filter((item) => item.userId !== user.id).slice(0, 49),
  ];

  return token;
}

function upsertUserFromGoogleProfile(db, profile) {
  const existingUser = db.users.find((item) => item.email === profile.email);
  const timestamp = nowIso();
  const user =
    existingUser ||
    {
      id: createId("usr"),
      email: profile.email,
      name: profile.name,
      paidUntil: null,
      cloudinaryFolder: sanitizeFolderSegment(profile.email),
      latestSync: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

  const mergedUser = {
    ...user,
    name: profile.name,
    updatedAt: timestamp,
  };

  db.users = existingUser
    ? db.users.map((item) => (item.id === existingUser.id ? mergedUser : item))
    : [mergedUser, ...db.users];

  return mergedUser;
}

function getSafeReturnTo(value) {
  if (!value) {
    return DEFAULT_WEB_ORIGIN;
  }

  try {
    const candidate = new URL(value);
    const isAllowed = ALLOWED_WEB_ORIGINS.some((origin) => {
      try {
        return candidate.origin === new URL(origin).origin;
      } catch {
        return false;
      }
    });

    if (!isAllowed) {
      return DEFAULT_WEB_ORIGIN;
    }

    return candidate.toString();
  } catch {
    return DEFAULT_WEB_ORIGIN;
  }
}

function buildReturnUrl(baseUrl, params) {
  const nextUrl = new URL(baseUrl);

  for (const [key, value] of Object.entries(params)) {
    nextUrl.searchParams.set(key, value);
  }

  return nextUrl.toString();
}

let cachedPayPalToken = null;

async function getPayPalAccessToken() {
  if (cachedPayPalToken && cachedPayPalToken.expiresAt > Date.now() + 60_000) {
    return cachedPayPalToken.value;
  }

  const config = requirePayPalConfig();
  const basicAuth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  const response = await fetch(`${config.baseUrl}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
    }),
  });

  const payload = await response.json();

  if (!response.ok || !payload.access_token) {
    throw new Error(payload.error_description || payload.error || "PayPal access token failed");
  }

  cachedPayPalToken = {
    value: payload.access_token,
    expiresAt: Date.now() + Number(payload.expires_in || 0) * 1000,
  };

  return cachedPayPalToken.value;
}

async function createPayPalOrder({ checkoutId, userId }) {
  const config = requirePayPalConfig();
  const accessToken = await getPayPalAccessToken();
  const returnUrl = `${API_PUBLIC_URL}/billing/paypal/callback`;
  const cancelUrl = `${API_PUBLIC_URL}/billing/paypal/cancel`;
  const response = await fetch(`${config.baseUrl}/v2/checkout/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      intent: "CAPTURE",
      purchase_units: [
        {
          custom_id: userId,
          invoice_id: checkoutId,
          description: "myInv annual sync access",
          amount: {
            currency_code: "USD",
            value: "10.00",
          },
        },
      ],
      application_context: {
        return_url: `${returnUrl}?checkoutId=${encodeURIComponent(checkoutId)}`,
        cancel_url: `${cancelUrl}?checkoutId=${encodeURIComponent(checkoutId)}`,
        user_action: "PAY_NOW",
      },
    }),
  });

  const payload = await response.json();

  if (!response.ok || !payload.id) {
    throw new Error(payload.message || payload.name || "PayPal order creation failed");
  }

  const approveLink = Array.isArray(payload.links)
    ? payload.links.find((link) => link.rel === "approve")?.href
    : null;

  if (!approveLink) {
    throw new Error("PayPal approval URL missing");
  }

  return {
    orderId: payload.id,
    approveUrl: approveLink,
  };
}

async function capturePayPalOrder(orderId) {
  const config = requirePayPalConfig();
  const accessToken = await getPayPalAccessToken();
  const response = await fetch(`${config.baseUrl}/v2/checkout/orders/${orderId}/capture`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });

  const payload = await response.json();

  if (!response.ok || payload.status !== "COMPLETED") {
    throw new Error(payload.message || payload.name || "PayPal capture failed");
  }

  return payload;
}

function serializeUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    paidUntil: user.paidUntil,
    cloudinaryFolder: user.cloudinaryFolder,
    latestSync: user.latestSync || null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function isPaid(user) {
  return Boolean(user.paidUntil && new Date(user.paidUntil).getTime() > Date.now());
}

async function appendLog(db, entry) {
  db.logs.unshift({
    id: createId("log"),
    createdAt: nowIso(),
    ...entry,
  });
  db.logs = db.logs.slice(0, 500);
}

async function authenticate(request, response, next) {
  const header = request.headers.authorization;

  if (!header?.startsWith("Bearer ")) {
    response.status(401).json({ error: "Missing bearer token" });
    return;
  }

  const token = header.slice("Bearer ".length);
  const db = await readDb();
  const session = db.sessions.find((item) => item.token === token);

  if (!session) {
    response.status(401).json({ error: "Invalid session" });
    return;
  }

  const user = db.users.find((item) => item.id === session.userId);

  if (!user) {
    response.status(401).json({ error: "User not found" });
    return;
  }

  request.auth = { token, user, db };
  next();
}

async function persistAuthTouch(token) {
  await mutateDb(async (db) => {
    db.sessions = db.sessions.map((session) =>
      session.token === token
        ? {
            ...session,
            lastSeenAt: nowIso(),
          }
        : session,
    );
    return db;
  });
}

async function uploadInventoryToCloudinary(user, state) {
  requireCloudinaryConfig();

  const prettyJson = JSON.stringify(state, null, 2);
  const encoded = Buffer.from(prettyJson).toString("base64");
  const folder = `${CLOUDINARY_SYNC_ROOT}/${user.cloudinaryFolder}`;
  const syncedAt = nowIso();
  const checksum = sha256(prettyJson);

  const latestResult = await cloudinary.uploader.upload(
    `data:application/json;base64,${encoded}`,
    {
      folder,
      public_id: "latest/inventory-db",
      overwrite: true,
      invalidate: true,
      resource_type: "raw",
      tags: ["myinv", "sync", user.id],
    },
  );

  await cloudinary.uploader.upload(`data:application/json;base64,${encoded}`, {
    folder,
    public_id: `history/inventory-db-${syncedAt.replace(/[:.]/g, "-")}`,
    overwrite: false,
    resource_type: "raw",
    tags: ["myinv", "sync-history", user.id],
  });

  return {
    publicId: latestResult.public_id,
    secureUrl: latestResult.secure_url,
    bytes: Buffer.byteLength(prettyJson),
    checksum,
    syncedAt,
  };
}

function validateInventoryState(state) {
  if (!state || typeof state !== "object") {
    return "Missing state payload";
  }

  if (!Array.isArray(state.items) || !Array.isArray(state.trash)) {
    return "State must contain items and trash arrays";
  }

  return null;
}

app.get("/health", (_request, response) => {
  response.json({
    ok: true,
    service: "myinv-api",
    time: nowIso(),
  });
});

app.get("/auth/google/start", async (request, response) => {
  const returnTo = getSafeReturnTo(String(request.query.returnTo || ""));

  try {
    const googleConfig = requireGoogleConfig();
    const state = createId("oauth");

    await mutateDb(async (db) => {
      db.oauthStates = [
        {
          id: state,
          returnTo,
          createdAt: nowIso(),
        },
        ...db.oauthStates.filter(
          (item) => Date.now() - new Date(item.createdAt).getTime() < 15 * 60 * 1000,
        ).slice(0, 99),
      ];
      return db;
    });

    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", googleConfig.clientId);
    authUrl.searchParams.set("redirect_uri", googleConfig.redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("access_type", "offline");
    authUrl.searchParams.set("prompt", "consent");

    response.redirect(authUrl.toString());
  } catch (error) {
    response.redirect(
      buildReturnUrl(returnTo, {
        syncError: error instanceof Error ? error.message : "Google login start failed",
      }),
    );
  }
});

app.get("/auth/google/callback", async (request, response) => {
  const code = String(request.query.code || "");
  const stateId = String(request.query.state || "");
  const oauthError = String(request.query.error || "");
  const db = await readDb();
  const state = db.oauthStates.find((item) => item.id === stateId);
  const returnTo = getSafeReturnTo(state?.returnTo || DEFAULT_WEB_ORIGIN);

  if (oauthError) {
    response.redirect(buildReturnUrl(returnTo, { syncError: oauthError }));
    return;
  }

  if (!code || !state) {
    response.redirect(buildReturnUrl(returnTo, { syncError: "Invalid Google callback state" }));
    return;
  }

  try {
    const googleConfig = requireGoogleConfig();
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        code,
        client_id: googleConfig.clientId,
        client_secret: googleConfig.clientSecret,
        redirect_uri: googleConfig.redirectUri,
        grant_type: "authorization_code",
      }),
    });

    const tokenPayload = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenPayload.access_token) {
      throw new Error(tokenPayload.error_description || tokenPayload.error || "Google token exchange failed");
    }

    const userInfoResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: {
        Authorization: `Bearer ${tokenPayload.access_token}`,
      },
    });
    const profile = await userInfoResponse.json();

    if (!userInfoResponse.ok || !profile.email) {
      throw new Error(profile.error_description || profile.error || "Google userinfo lookup failed");
    }

    let sessionToken = "";

    await mutateDb(async (currentDb) => {
      currentDb.oauthStates = currentDb.oauthStates.filter((item) => item.id !== stateId);
      const user = upsertUserFromGoogleProfile(currentDb, {
        email: String(profile.email).trim().toLowerCase(),
        name: String(profile.name || profile.given_name || profile.email).trim(),
      });
      sessionToken = createSessionForUser(currentDb, user);

      await appendLog(currentDb, {
        userId: user.id,
        type: "auth.login",
        message: "Google OAuth login completed",
        meta: { email: user.email },
      });

      return currentDb;
    });

    response.redirect(
      buildReturnUrl(returnTo, {
        syncToken: sessionToken,
      }),
    );
  } catch (error) {
    await mutateDb(async (currentDb) => {
      currentDb.oauthStates = currentDb.oauthStates.filter((item) => item.id !== stateId);
      return currentDb;
    });

    response.redirect(
      buildReturnUrl(returnTo, {
        syncError: error instanceof Error ? error.message : "Google login failed",
      }),
    );
  }
});

app.get("/auth/session", authenticate, async (request, response) => {
  await persistAuthTouch(request.auth.token);
  response.json({
    user: serializeUser(request.auth.user),
    access: {
      canSync: isPaid(request.auth.user),
    },
  });
});

app.post("/auth/logout", authenticate, async (request, response) => {
  await mutateDb(async (db) => {
    db.sessions = db.sessions.filter((item) => item.token !== request.auth.token);
    await appendLog(db, {
      userId: request.auth.user.id,
      type: "auth.logout",
      message: "Session closed",
      meta: {},
    });
    return db;
  });

  response.json({ ok: true });
});

app.post("/billing/paypal/create-order", authenticate, async (request, response) => {
  try {
    const checkoutId = createId("ppchk");
    const returnTo = getSafeReturnTo(String(request.body?.returnTo || ""));
    const order = await createPayPalOrder({
      checkoutId,
      userId: request.auth.user.id,
    });

    await mutateDb(async (db) => {
      db.pendingPayments = [
        {
          id: checkoutId,
          orderId: order.orderId,
          userId: request.auth.user.id,
          returnTo,
          createdAt: nowIso(),
          status: "created",
        },
        ...db.pendingPayments.filter(
          (item) => Date.now() - new Date(item.createdAt).getTime() < 24 * 60 * 60 * 1000,
        ).slice(0, 199),
      ];

      await appendLog(db, {
        userId: request.auth.user.id,
        type: "billing.paypal.created",
        message: "PayPal order created",
        meta: { checkoutId, orderId: order.orderId, amountUsd: 10 },
      });

      return db;
    });

    response.json({
      ok: true,
      approveUrl: order.approveUrl,
    });
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : "PayPal order creation failed",
    });
  }
});

app.get("/billing/paypal/callback", async (request, response) => {
  const checkoutId = String(request.query.checkoutId || "");
  const token = String(request.query.token || "");

  const db = await readDb();
  const pendingPayment = db.pendingPayments.find((item) => item.id === checkoutId);

  const returnTo = getSafeReturnTo(pendingPayment?.returnTo || DEFAULT_WEB_ORIGIN);

  if (!checkoutId || !token || !pendingPayment) {
    response.redirect(buildReturnUrl(DEFAULT_WEB_ORIGIN, { syncError: "Invalid PayPal callback" }));
    return;
  }

  try {
    await capturePayPalOrder(token);

    await mutateDb(async (currentDb) => {
      const currentUser = currentDb.users.find((item) => item.id === pendingPayment.userId);

      if (!currentUser) {
        throw new Error("User not found for PayPal capture");
      }

      const anchor =
        currentUser.paidUntil && new Date(currentUser.paidUntil).getTime() > Date.now()
          ? new Date(currentUser.paidUntil)
          : new Date();
      anchor.setFullYear(anchor.getFullYear() + 1);
      const paidUntil = anchor.toISOString();

      currentDb.users = currentDb.users.map((item) =>
        item.id === currentUser.id
          ? {
              ...item,
              paidUntil,
              updatedAt: nowIso(),
            }
          : item,
      );

      currentDb.pendingPayments = currentDb.pendingPayments.filter((item) => item.id !== checkoutId);

      await appendLog(currentDb, {
        userId: currentUser.id,
        type: "billing.paypal.completed",
        message: "PayPal annual payment approved",
        meta: { amountUsd: 10, paidUntil, orderId: token },
      });

      return currentDb;
    });

    response.redirect(buildReturnUrl(returnTo, { syncNotice: "PayPal payment approved. Sync unlocked for one year." }));
  } catch (error) {
    await mutateDb(async (currentDb) => {
      currentDb.pendingPayments = currentDb.pendingPayments.map((item) =>
        item.id === checkoutId
          ? {
              ...item,
              status: "failed",
            }
          : item,
      );
      return currentDb;
    });

    response.redirect(
      buildReturnUrl(returnTo, {
        syncError: error instanceof Error ? error.message : "PayPal capture failed",
      }),
    );
  }
});

app.get("/billing/paypal/cancel", async (request, response) => {
  const checkoutId = String(request.query.checkoutId || "");
  let returnTo = DEFAULT_WEB_ORIGIN;

  if (checkoutId) {
    await mutateDb(async (db) => {
      const pendingPayment = db.pendingPayments.find((item) => item.id === checkoutId);
      returnTo = getSafeReturnTo(pendingPayment?.returnTo || DEFAULT_WEB_ORIGIN);
      db.pendingPayments = db.pendingPayments.map((item) =>
        item.id === checkoutId
          ? {
              ...item,
              status: "cancelled",
            }
          : item,
      );
      return db;
    });
  }

  response.redirect(buildReturnUrl(returnTo, { syncError: "PayPal checkout cancelled" }));
});

app.get("/logs", authenticate, async (request, response) => {
  await persistAuthTouch(request.auth.token);
  const db = await readDb();
  const logs = db.logs.filter((item) => item.userId === request.auth.user.id).slice(0, 20);
  response.json({ logs });
});

app.post("/sync/push", authenticate, async (request, response) => {
  if (!isPaid(request.auth.user)) {
    response.status(403).json({ error: "Active annual payment required for sync" });
    return;
  }

  const validationError = validateInventoryState(request.body?.state);

  if (validationError) {
    response.status(400).json({ error: validationError });
    return;
  }

  try {
    const syncResult = await uploadInventoryToCloudinary(request.auth.user, request.body.state);
    const nextDb = await mutateDb(async (db) => {
      db.users = db.users.map((item) =>
        item.id === request.auth.user.id
          ? {
              ...item,
              latestSync: syncResult,
              updatedAt: nowIso(),
            }
          : item,
      );

      await appendLog(db, {
        userId: request.auth.user.id,
        type: "sync.push",
        message: "Inventory pushed to Cloudinary",
        meta: {
          itemCount: request.body.state.items.length,
          trashCount: request.body.state.trash.length,
          checksum: syncResult.checksum,
          bytes: syncResult.bytes,
        },
      });

      return db;
    });

    const user = nextDb.users.find((item) => item.id === request.auth.user.id);
    response.json({
      ok: true,
      user: serializeUser(user),
      sync: syncResult,
    });
  } catch (error) {
    await mutateDb(async (db) => {
      await appendLog(db, {
        userId: request.auth.user.id,
        type: "sync.push.failed",
        message: "Cloudinary sync push failed",
        meta: { error: error instanceof Error ? error.message : "Unknown error" },
      });
      return db;
    });

    response.status(500).json({
      error: error instanceof Error ? error.message : "Sync push failed",
    });
  }
});

app.get("/sync/pull", authenticate, async (request, response) => {
  if (!isPaid(request.auth.user)) {
    response.status(403).json({ error: "Active annual payment required for sync" });
    return;
  }

  const latestSync = request.auth.user.latestSync;

  if (!latestSync?.secureUrl) {
    response.status(404).json({ error: "No cloud sync found yet" });
    return;
  }

  try {
    const remoteResponse = await fetch(latestSync.secureUrl);

    if (!remoteResponse.ok) {
      throw new Error(`Cloudinary download failed with ${remoteResponse.status}`);
    }

    const state = await remoteResponse.json();
    const validationError = validateInventoryState(state);

    if (validationError) {
      throw new Error(validationError);
    }

    await mutateDb(async (db) => {
      await appendLog(db, {
        userId: request.auth.user.id,
        type: "sync.pull",
        message: "Inventory pulled from Cloudinary",
        meta: {
          itemCount: state.items.length,
          trashCount: state.trash.length,
          checksum: latestSync.checksum,
        },
      });
      return db;
    });

    response.json({
      ok: true,
      state,
      sync: latestSync,
    });
  } catch (error) {
    await mutateDb(async (db) => {
      await appendLog(db, {
        userId: request.auth.user.id,
        type: "sync.pull.failed",
        message: "Cloudinary sync pull failed",
        meta: { error: error instanceof Error ? error.message : "Unknown error" },
      });
      return db;
    });

    response.status(500).json({
      error: error instanceof Error ? error.message : "Sync pull failed",
    });
  }
});

app.listen(PORT, () => {
  console.log(`myInv API listening on http://localhost:${PORT}`);
});
