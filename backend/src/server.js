require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const sendgridMail = require("@sendgrid/mail");
const twilio = require("twilio");
const { Pool } = require("pg");
const { WebSocketServer } = require("ws");

const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json());

const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret";
const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "dev-refresh-secret";
const PLATFORM_FEE_RATE = Number(process.env.PLATFORM_FEE_RATE || 0.2);
const DATABASE_URL = process.env.DATABASE_URL;
const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY || "";
const SENDGRID_FROM_EMAIL = process.env.SENDGRID_FROM_EMAIL || "";
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || "";
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || "";
const TWILIO_FROM_PHONE = process.env.TWILIO_FROM_PHONE || "";

const pool = new Pool({
  connectionString: DATABASE_URL
});

const hasSendgrid = Boolean(SENDGRID_API_KEY && SENDGRID_FROM_EMAIL);
const hasTwilio = Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM_PHONE);

if (hasSendgrid) {
  sendgridMail.setApiKey(SENDGRID_API_KEY);
}
const twilioClient = hasTwilio ? twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN) : null;

function createId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "15m" });
}

function issueRefreshToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, typ: "refresh" }, JWT_REFRESH_SECRET, { expiresIn: "30d" });
}

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing bearer token" });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid token" });
  }
}

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      email_verified_at TIMESTAMPTZ,
      phone_verified_at TIMESTAMPTZ,
      role TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS streams (
      id TEXT PRIMARY KEY,
      streamer_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT PRIMARY KEY REFERENCES users(id),
      gross_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
      platform_fee_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
      net_usd NUMERIC(12,2) NOT NULL DEFAULT 0,
      pending_withdrawal_usd NUMERIC(12,2) NOT NULL DEFAULT 0
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      type TEXT NOT NULL,
      amount_usd NUMERIC(12,2) NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS one_time_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      target TEXT,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function randomCode(length = 6) {
  const min = 10 ** (length - 1);
  const max = 10 ** length - 1;
  return String(Math.floor(Math.random() * (max - min + 1)) + min);
}

async function createOneTimeToken(userId, type, target, ttlMinutes = 15) {
  const rawCode = randomCode(6);
  const tokenHash = await bcrypt.hash(rawCode, 10);
  const id = createId("ott");
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO one_time_tokens (id, user_id, type, target, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, userId, type, target || null, tokenHash, expiresAt]
  );
  return rawCode;
}

async function sendEmailCode(toEmail, code, purposeLabel) {
  const message = `Your ${purposeLabel} code is ${code}. It expires in 15 minutes.`;
  if (!hasSendgrid) {
    return { delivered: false, channel: "email", reason: "sendgrid_not_configured", message };
  }
  try {
    await sendgridMail.send({
      to: toEmail,
      from: SENDGRID_FROM_EMAIL,
      subject: `Your ${purposeLabel} code`,
      text: message
    });
    return { delivered: true, channel: "email" };
  } catch (error) {
    return { delivered: false, channel: "email", reason: "sendgrid_send_failed", detail: String(error.message || error) };
  }
}

async function sendSmsCode(toPhone, code, purposeLabel) {
  const message = `Your ${purposeLabel} code is ${code}. Expires in 15 minutes.`;
  if (!hasTwilio || !twilioClient) {
    return { delivered: false, channel: "phone", reason: "twilio_not_configured", message };
  }
  try {
    await twilioClient.messages.create({
      to: toPhone,
      from: TWILIO_FROM_PHONE,
      body: message
    });
    return { delivered: true, channel: "phone" };
  } catch (error) {
    return { delivered: false, channel: "phone", reason: "twilio_send_failed", detail: String(error.message || error) };
  }
}

async function getWallet(userId) {
  const existing = await pool.query(
    `SELECT user_id, gross_usd, platform_fee_usd, net_usd, pending_withdrawal_usd
     FROM wallets WHERE user_id = $1`,
    [userId]
  );
  if (existing.rowCount > 0) {
    return existing.rows[0];
  }

  await pool.query(
    `INSERT INTO wallets (user_id, gross_usd, platform_fee_usd, net_usd, pending_withdrawal_usd)
     VALUES ($1, 0, 0, 0, 0)`,
    [userId]
  );
  const created = await pool.query(
    `SELECT user_id, gross_usd, platform_fee_usd, net_usd, pending_withdrawal_usd
     FROM wallets WHERE user_id = $1`,
    [userId]
  );
  return created.rows[0];
}

async function addLedger(client, userId, type, amountUSD, metadata = {}) {
  const item = {
    id: createId("led"),
    userId,
    type,
    amountUSD,
    metadata
  };
  await client.query(
    `INSERT INTO ledger (id, user_id, type, amount_usd, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [item.id, item.userId, item.type, item.amountUSD, JSON.stringify(item.metadata)]
  );
  return item;
}

async function creditCreator(userId, grossUSD, reason, metadata = {}) {
  const platformFeeUSD = grossUSD * PLATFORM_FEE_RATE;
  const netUSD = grossUSD - platformFeeUSD;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO wallets (user_id, gross_usd, platform_fee_usd, net_usd, pending_withdrawal_usd)
       VALUES ($1, 0, 0, 0, 0)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId]
    );
    await client.query(
      `UPDATE wallets
       SET gross_usd = gross_usd + $2,
           platform_fee_usd = platform_fee_usd + $3,
           net_usd = net_usd + $4
       WHERE user_id = $1`,
      [userId, grossUSD, platformFeeUSD, netUSD]
    );
    await addLedger(client, userId, "CREDIT_GROSS", grossUSD, { reason, ...metadata });
    await addLedger(client, userId, "FEE", -platformFeeUSD, { reason, ...metadata });
    await addLedger(client, userId, "CREDIT_NET", netUSD, { reason, ...metadata });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "irl-streaming-backend", db: "connected" });
  } catch {
    res.status(500).json({ ok: false, service: "irl-streaming-backend", db: "disconnected" });
  }
});

app.post("/auth/register", async (req, res) => {
  const { username, password, email = null, phone = null, role = "viewer" } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: "username and password required" });
  const existing = await pool.query(`SELECT id FROM users WHERE username = $1`, [username]);
  if (existing.rowCount > 0) return res.status(409).json({ error: "username already exists" });

  const user = {
    id: createId("usr"),
    username,
    passwordHash: await bcrypt.hash(password, 12),
    role,
    createdAt: new Date().toISOString()
  };
  await pool.query(
    `INSERT INTO users (id, username, password_hash, email, phone, role, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [user.id, user.username, user.passwordHash, email, phone, user.role, user.createdAt]
  );
  await pool.query(
    `INSERT INTO wallets (user_id, gross_usd, platform_fee_usd, net_usd, pending_withdrawal_usd)
     VALUES ($1, 0, 0, 0, 0)
     ON CONFLICT (user_id) DO NOTHING`,
    [user.id]
  );
  const token = issueToken(user);
  const refreshToken = issueRefreshToken(user);
  const refreshTokenHash = await bcrypt.hash(refreshToken, 10);
  const refreshTokenId = createId("rtk");
  const refreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [refreshTokenId, user.id, refreshTokenHash, refreshTokenExpiresAt]
  );
  const verification = {};
  if (email) {
    const emailCode = await createOneTimeToken(user.id, "VERIFY_EMAIL", email, 15);
    const delivery = await sendEmailCode(email, emailCode, "email verification");
    verification.email = {
      requested: true,
      delivered: delivery.delivered,
      reason: delivery.reason || null,
      code: delivery.delivered ? undefined : emailCode
    };
  }
  if (phone) {
    const phoneCode = await createOneTimeToken(user.id, "VERIFY_PHONE", phone, 15);
    const delivery = await sendSmsCode(phone, phoneCode, "phone verification");
    verification.phone = {
      requested: true,
      delivered: delivery.delivered,
      reason: delivery.reason || null,
      code: delivery.delivered ? undefined : phoneCode
    };
  }
  return res.status(201).json({
    token,
    refreshToken,
    user: {
      id: user.id,
      username: user.username,
      email,
      phone,
      emailVerified: false,
      phoneVerified: false,
      role: user.role
    },
    verification
  });
});

app.post("/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: "username and password required" });

  const result = await pool.query(
    `SELECT id, username, password_hash, email, phone, email_verified_at, phone_verified_at, role FROM users WHERE username = $1`,
    [username]
  );
  if (result.rowCount === 0) return res.status(401).json({ error: "invalid credentials" });
  const user = result.rows[0];
  const isValidPassword = await bcrypt.compare(password, user.password_hash);
  if (!isValidPassword) return res.status(401).json({ error: "invalid credentials" });

  await pool.query(
    `UPDATE refresh_tokens
     SET revoked_at = NOW()
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [user.id]
  );

  const token = issueToken(user);
  const refreshToken = issueRefreshToken(user);
  const refreshTokenHash = await bcrypt.hash(refreshToken, 10);
  const refreshTokenId = createId("rtk");
  const refreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [refreshTokenId, user.id, refreshTokenHash, refreshTokenExpiresAt]
  );
  return res.json({
    token,
    refreshToken,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      phone: user.phone,
      emailVerified: Boolean(user.email_verified_at),
      phoneVerified: Boolean(user.phone_verified_at),
      role: user.role
    }
  });
});

app.post("/auth/refresh", async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!refreshToken) return res.status(400).json({ error: "refreshToken required" });
  let payload;
  try {
    payload = jwt.verify(refreshToken, JWT_REFRESH_SECRET);
  } catch {
    return res.status(401).json({ error: "invalid refresh token" });
  }

  const tokens = await pool.query(
    `SELECT id, token_hash, expires_at
     FROM refresh_tokens
     WHERE user_id = $1 AND revoked_at IS NULL
     ORDER BY created_at DESC`,
    [payload.sub]
  );
  let matched = null;
  for (const row of tokens.rows) {
    // Compare against hashed stored refresh tokens to allow rotation.
    const ok = await bcrypt.compare(refreshToken, row.token_hash);
    if (ok) {
      matched = row;
      break;
    }
  }
  if (!matched) return res.status(401).json({ error: "refresh token not recognized" });
  if (new Date(matched.expires_at).getTime() <= Date.now()) {
    await pool.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1`, [matched.id]);
    return res.status(401).json({ error: "refresh token expired" });
  }

  const userResult = await pool.query(
    `SELECT id, username, email, phone, email_verified_at, phone_verified_at, role FROM users WHERE id = $1`,
    [payload.sub]
  );
  if (userResult.rowCount === 0) return res.status(404).json({ error: "user not found" });
  const user = userResult.rows[0];

  await pool.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1`, [matched.id]);
  const newRefreshToken = issueRefreshToken(user);
  const newRefreshTokenHash = await bcrypt.hash(newRefreshToken, 10);
  const newRefreshTokenId = createId("rtk");
  const newRefreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await pool.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [newRefreshTokenId, user.id, newRefreshTokenHash, newRefreshTokenExpiresAt]
  );

  const token = issueToken(user);
  return res.json({
    token,
    refreshToken: newRefreshToken,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      phone: user.phone,
      emailVerified: Boolean(user.email_verified_at),
      phoneVerified: Boolean(user.phone_verified_at),
      role: user.role
    }
  });
});

app.post("/auth/logout", auth, async (req, res) => {
  await pool.query(
    `UPDATE refresh_tokens
     SET revoked_at = NOW()
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [req.user.sub]
  );
  return res.json({ ok: true });
});

app.get("/me", auth, async (req, res) => {
  const user = await pool.query(
    `SELECT id, username, email, phone, email_verified_at, phone_verified_at, role FROM users WHERE id = $1`,
    [req.user.sub]
  );
  if (user.rowCount === 0) return res.status(404).json({ error: "user not found" });
  const row = user.rows[0];
  return res.json({
    id: row.id,
    username: row.username,
    email: row.email,
    phone: row.phone,
    emailVerified: Boolean(row.email_verified_at),
    phoneVerified: Boolean(row.phone_verified_at),
    role: row.role
  });
});

app.post("/auth/verification/request", auth, async (req, res) => {
  const { channel } = req.body || {};
  if (!["email", "phone"].includes(channel)) {
    return res.status(400).json({ error: "channel must be email or phone" });
  }
  const userResult = await pool.query(`SELECT id, email, phone FROM users WHERE id = $1`, [req.user.sub]);
  if (userResult.rowCount === 0) return res.status(404).json({ error: "user not found" });
  const user = userResult.rows[0];
  const target = channel === "email" ? user.email : user.phone;
  if (!target) return res.status(400).json({ error: `no ${channel} on account` });

  const type = channel === "email" ? "VERIFY_EMAIL" : "VERIFY_PHONE";
  const code = await createOneTimeToken(user.id, type, target, 15);
  const delivery =
    channel === "email"
      ? await sendEmailCode(target, code, "email verification")
      : await sendSmsCode(target, code, "phone verification");

  return res.json({
    ok: true,
    channel,
    delivered: delivery.delivered,
    reason: delivery.reason || null,
    code: delivery.delivered ? undefined : code
  });
});

app.post("/auth/verification/confirm", auth, async (req, res) => {
  const { channel, code } = req.body || {};
  if (!["email", "phone"].includes(channel) || !code) {
    return res.status(400).json({ error: "channel and code are required" });
  }
  const type = channel === "email" ? "VERIFY_EMAIL" : "VERIFY_PHONE";
  const tokenResult = await pool.query(
    `SELECT id, token_hash, expires_at
     FROM one_time_tokens
     WHERE user_id = $1 AND type = $2 AND consumed_at IS NULL
     ORDER BY created_at DESC`,
    [req.user.sub, type]
  );
  let matched = null;
  for (const row of tokenResult.rows) {
    const ok = await bcrypt.compare(String(code), row.token_hash);
    if (ok) {
      matched = row;
      break;
    }
  }
  if (!matched) return res.status(400).json({ error: "invalid verification code" });
  if (new Date(matched.expires_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: "verification code expired" });
  }

  const field = channel === "email" ? "email_verified_at" : "phone_verified_at";
  await pool.query(`UPDATE users SET ${field} = NOW() WHERE id = $1`, [req.user.sub]);
  await pool.query(`UPDATE one_time_tokens SET consumed_at = NOW() WHERE id = $1`, [matched.id]);
  return res.json({ ok: true, channel, verified: true });
});

app.post("/auth/password-reset/request", async (req, res) => {
  const { username } = req.body || {};
  if (!username) return res.status(400).json({ error: "username required" });
  const userResult = await pool.query(`SELECT id, email, phone FROM users WHERE username = $1`, [username]);
  if (userResult.rowCount === 0) {
    return res.json({ ok: true });
  }
  const userId = userResult.rows[0].id;
  const email = userResult.rows[0].email;
  const phone = userResult.rows[0].phone;
  const code = await createOneTimeToken(userId, "PASSWORD_RESET", username, 15);
  let delivery = null;
  if (email) {
    delivery = await sendEmailCode(email, code, "password reset");
  } else if (phone) {
    delivery = await sendSmsCode(phone, code, "password reset");
  } else {
    delivery = { delivered: false, reason: "no_email_or_phone" };
  }
  return res.json({
    ok: true,
    delivered: delivery.delivered,
    reason: delivery.reason || null,
    resetCode: delivery.delivered ? undefined : code
  });
});

app.post("/auth/password-reset/confirm", async (req, res) => {
  const { username, code, newPassword } = req.body || {};
  if (!username || !code || !newPassword) {
    return res.status(400).json({ error: "username, code and newPassword are required" });
  }
  const userResult = await pool.query(`SELECT id FROM users WHERE username = $1`, [username]);
  if (userResult.rowCount === 0) return res.status(404).json({ error: "user not found" });
  const userId = userResult.rows[0].id;

  const tokenResult = await pool.query(
    `SELECT id, token_hash, expires_at
     FROM one_time_tokens
     WHERE user_id = $1 AND type = 'PASSWORD_RESET' AND consumed_at IS NULL
     ORDER BY created_at DESC`,
    [userId]
  );
  let matched = null;
  for (const row of tokenResult.rows) {
    const ok = await bcrypt.compare(String(code), row.token_hash);
    if (ok) {
      matched = row;
      break;
    }
  }
  if (!matched) return res.status(400).json({ error: "invalid reset code" });
  if (new Date(matched.expires_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: "reset code expired" });
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await pool.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, passwordHash]);
  await pool.query(`UPDATE one_time_tokens SET consumed_at = NOW() WHERE id = $1`, [matched.id]);
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  );
  return res.json({ ok: true });
});

app.post("/streams/start", auth, async (req, res) => {
  const { title } = req.body || {};
  const stream = {
    id: createId("str"),
    streamerId: req.user.sub,
    title: title || "Untitled IRL Stream",
    status: "live",
    startedAt: new Date().toISOString(),
    endedAt: null
  };
  await pool.query(
    `INSERT INTO streams (id, streamer_id, title, status, started_at, ended_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [stream.id, stream.streamerId, stream.title, stream.status, stream.startedAt, stream.endedAt]
  );
  broadcast({ type: "STREAM_STARTED", stream });
  return res.status(201).json(stream);
});

app.get("/streams/live", auth, async (_req, res) => {
  const live = await pool.query(
    `SELECT s.id, s.title AS name, s.streamer_id AS "streamerId", u.username AS "streamerName", s.started_at AS "startedAt"
     FROM streams s
     JOIN users u ON u.id = s.streamer_id
     WHERE s.status = 'live'
     ORDER BY s.started_at DESC`
  );
  return res.json(live.rows);
});

app.post("/streams/:id/end", auth, async (req, res) => {
  const stream = await pool.query(
    `SELECT id, streamer_id AS "streamerId", title, status, started_at AS "startedAt", ended_at AS "endedAt"
     FROM streams WHERE id = $1`,
    [req.params.id]
  );
  if (stream.rowCount === 0) return res.status(404).json({ error: "stream not found" });
  if (stream.rows[0].streamerId !== req.user.sub) return res.status(403).json({ error: "not stream owner" });

  const endedAt = new Date().toISOString();
  await pool.query(`UPDATE streams SET status = 'ended', ended_at = $2 WHERE id = $1`, [req.params.id, endedAt]);
  const updated = { ...stream.rows[0], status: "ended", endedAt };
  broadcast({ type: "STREAM_ENDED", streamId: req.params.id });
  return res.json(updated);
});

app.post("/gifts/send", auth, async (req, res) => {
  const { streamId, receiverId, coins } = req.body || {};
  if (!streamId || !receiverId || !Number.isFinite(Number(coins))) {
    return res.status(400).json({ error: "streamId, receiverId, and numeric coins are required" });
  }

  const stream = await pool.query(`SELECT id, streamer_id AS "streamerId" FROM streams WHERE id = $1`, [streamId]);
  if (stream.rowCount === 0) return res.status(404).json({ error: "stream not found" });
  if (stream.rows[0].streamerId !== receiverId) return res.status(400).json({ error: "receiver must match stream owner" });

  const receiver = await pool.query(`SELECT id FROM users WHERE id = $1`, [receiverId]);
  if (receiver.rowCount === 0) return res.status(404).json({ error: "receiver not found" });
  const grossUSD = Number(coins) * 0.01;
  await creditCreator(receiverId, grossUSD, "gift", { streamId, senderId: req.user.sub, coins: Number(coins) });
  broadcast({ type: "GIFT_SENT", streamId, senderId: req.user.sub, receiverId, coins: Number(coins) });
  return res.status(201).json({ ok: true, streamId, receiverId, grossUSD });
});

app.post("/subscriptions/create", auth, async (req, res) => {
  const { creatorId, usd = 7 } = req.body || {};
  if (!creatorId) return res.status(400).json({ error: "creatorId required" });
  const amount = Number(usd);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "invalid subscription amount" });

  const creator = await pool.query(`SELECT id FROM users WHERE id = $1`, [creatorId]);
  if (creator.rowCount === 0) return res.status(404).json({ error: "creator not found" });
  await creditCreator(creatorId, amount, "subscription", { subscriberId: req.user.sub });
  broadcast({ type: "SUBSCRIPTION_CREATED", creatorId, subscriberId: req.user.sub, usd: amount });
  return res.status(201).json({ ok: true, creatorId, usd: amount });
});

app.get("/wallet", auth, async (req, res) => {
  const wallet = await getWallet(req.user.sub);
  const availableUSD = Math.max(Number(wallet.net_usd) - Number(wallet.pending_withdrawal_usd), 0);
  return res.json({
    userId: wallet.user_id,
    grossUSD: Number(wallet.gross_usd),
    platformFeeUSD: Number(wallet.platform_fee_usd),
    netUSD: Number(wallet.net_usd),
    pendingWithdrawalUSD: Number(wallet.pending_withdrawal_usd),
    availableUSD
  });
});

app.get("/wallet/ledger", auth, async (req, res) => {
  const items = await pool.query(
    `SELECT id, user_id AS "userId", type, amount_usd AS "amountUSD", metadata, created_at AS "createdAt"
     FROM ledger
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.sub]
  );
  return res.json(
    items.rows.map((r) => ({
      ...r,
      amountUSD: Number(r.amountUSD)
    }))
  );
});

app.post("/wallet/withdraw", auth, async (req, res) => {
  const { amountUSD } = req.body || {};
  const amount = Number(amountUSD);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "invalid amountUSD" });

  const wallet = await getWallet(req.user.sub);
  const availableUSD = Number(wallet.net_usd) - Number(wallet.pending_withdrawal_usd);
  if (amount > availableUSD) return res.status(400).json({ error: "amount exceeds available balance" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE wallets
       SET pending_withdrawal_usd = pending_withdrawal_usd + $2
       WHERE user_id = $1`,
      [req.user.sub, amount]
    );
    await addLedger(client, req.user.sub, "WITHDRAW_REQUEST", -amount, {});
    const updated = await client.query(
      `SELECT pending_withdrawal_usd FROM wallets WHERE user_id = $1`,
      [req.user.sub]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      ok: true,
      pendingWithdrawalUSD: Number(updated.rows[0].pending_withdrawal_usd)
    });
  } catch (error) {
    await client.query("ROLLBACK");
    return res.status(500).json({ error: "withdraw failed" });
  } finally {
    client.release();
  }
});

let wss;
let sockets = new Set();

function setupRealtime(server) {
  wss = new WebSocketServer({ server, path: "/realtime" });
  sockets = new Set();
  wss.on("connection", (socket) => {
    sockets.add(socket);
    socket.send(JSON.stringify({ type: "CONNECTED", ts: Date.now() }));
    socket.on("close", () => sockets.delete(socket));
  });
}

function broadcast(event) {
  const payload = JSON.stringify({ ...event, ts: Date.now() });
  for (const socket of sockets) {
    if (socket.readyState === 1) {
      socket.send(payload);
    }
  }
}

async function start() {
  await ensureSchema();
  const server = app.listen(PORT, () => {
    console.log(`API running on http://localhost:${PORT}`);
  });
  setupRealtime(server);
}

start().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
