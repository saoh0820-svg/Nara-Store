
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { z } = require('zod');
const crypto = require('crypto');
const { Resend } = require('resend');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be a valid TCP port number.');
}
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('Set JWT_SECRET to a random value at least 32 characters long.');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : (process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false),
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
pool.on('error', err => console.error('Unexpected PostgreSQL pool error:', err));

// Resend email API. Keep the API key only in Render environment variables.
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const EMAIL_FROM = process.env.MAIL_FROM || '';
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'https://saoh0820-svg.github.io';
const CODE_TTL_MINUTES = 10;
const RESEND_WAIT_SECONDS = 60;
const codeDigest = (email, code) => crypto.createHmac('sha256', JWT_SECRET).update(`${email}:${code}`).digest('hex');

async function sendVerificationCode(userId, email) {
  if (!resend || !EMAIL_FROM) {
    throw Object.assign(new Error('Resend email delivery is not configured. Set RESEND_API_KEY and MAIL_FROM in Render.'), { status: 503 });
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const digest = codeDigest(email, code);
  const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);
  // Store the code hash before sending, but only start the resend cooldown
  // after Resend confirms acceptance. A failed send can then be retried immediately.
  await pool.query(
    `UPDATE users SET verification_code_hash=$1, verification_code_expires_at=$2,
      verification_code_sent_at=NULL, verification_code_attempts=0 WHERE id=$3`,
    [digest, expiresAt, userId]
  );
  const { data, error } = await resend.emails.send({
    from: EMAIL_FROM,
    to: [email],
    subject: 'Verify your Nara-Store email',
    text: `Your Nara-Store verification code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. If you did not create this account, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#222"><h2 style="letter-spacing:3px">NARA.</h2><h1>Verify your email</h1><p>Enter this code to finish creating your Nara-Store account:</p><div style="font-size:32px;font-weight:700;letter-spacing:9px;padding:18px;background:#f4f1ec;text-align:center">${code}</div><p>This code expires in ${CODE_TTL_MINUTES} minutes. If you did not request it, ignore this message.</p></div>`
  });
  if (error) {
    console.error('Resend API rejected verification email:', error);
    throw Object.assign(new Error(error.message || 'Resend could not send the verification email.'), { status: 502 });
  }
  if (!data?.id) {
    throw Object.assign(new Error('Resend did not confirm the verification email.'), { status: 502 });
  }
  await pool.query('UPDATE users SET verification_code_sent_at=NOW() WHERE id=$1', [userId]);
}
async function sendPasswordResetCode(userId, email) {
  if (!resend || !EMAIL_FROM) {
    throw Object.assign(new Error('Email delivery is not configured. Set RESEND_API_KEY and a valid verified MAIL_FROM in Render.'), { status: 503 });
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const digest = crypto.createHmac('sha256', JWT_SECRET).update(`password-reset:${email}:${code}`).digest('hex');
  const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);
  await pool.query(
    `UPDATE users SET password_reset_code_hash=$1, password_reset_code_expires_at=$2,
      password_reset_code_sent_at=NULL, password_reset_code_attempts=0 WHERE id=$3`,
    [digest, expiresAt, userId]
  );
  const { data, error } = await resend.emails.send({
    from: EMAIL_FROM,
    to: [email],
    subject: 'Reset your Nara-Store password',
    text: `Your Nara-Store password reset code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. If you did not request this, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:28px;color:#222"><h2 style="letter-spacing:3px">NARA.</h2><h1>Password reset</h1><p>Use this code to reset your Nara-Store password:</p><div style="font-size:32px;font-weight:700;letter-spacing:9px;padding:18px;background:#f4f1ec;text-align:center">${code}</div><p>This code expires in ${CODE_TTL_MINUTES} minutes. If you did not request it, ignore this message.</p></div>`
  });
  if (error || !data?.id) {
    console.error('Resend password-reset email failed:', error || 'No message ID returned');
    throw Object.assign(new Error(error?.message || 'Resend did not confirm the password-reset email.'), { status: 502 });
  }
  await pool.query('UPDATE users SET password_reset_code_sent_at=NOW() WHERE id=$1', [userId]);
}

function setAuthCookie(res, user) {
  res.cookie('nara_token', signToken(user), {
    httpOnly: true, sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 7 * 864e5
  });
}

const seedProducts = [
  ['Everyday Leather Tote','A clean everyday carry bag.','Accessories','physical','39.90','https://images.unsplash.com/photo-1548036328-c9fa89d128fa?w=900',12],
  ['Minimalist Watch','A timeless everyday accessory.','Accessories','physical','59.00','https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=900',8],
  ['Digital Planner','A practical digital planning template.','Digital Goods','digital','12.00','https://images.unsplash.com/photo-1517842645767-c639042777db?w=900',999],
  ['Wireless Headphones','Comfortable wireless listening.','Electronics','physical','69.00','https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=900',15],
  ['Business Template Kit','Editable templates for small businesses.','Digital Goods','digital','19.00','https://images.unsplash.com/photo-1455390582262-044cdead277a?w=900',999],
  ['Classic Sneakers','Versatile everyday sneakers.','Fashion','physical','49.00','https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=900',10]
];

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      email VARCHAR(190) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      email_verified BOOLEAN NOT NULL DEFAULT FALSE,
      verification_code_hash TEXT,
      verification_code_expires_at TIMESTAMPTZ,
      verification_code_sent_at TIMESTAMPTZ,
      verification_code_attempts INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code_expires_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code_sent_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_code_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_code_expires_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_code_sent_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_code_attempts INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS products (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category VARCHAR(80) NOT NULL,
      type VARCHAR(20) NOT NULL DEFAULT 'physical' CHECK (type IN ('physical','digital')),
      price NUMERIC(12,2) NOT NULL CHECK (price >= 0),
      image TEXT NOT NULL DEFAULT '',
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      customer_name VARCHAR(120) NOT NULL,
      email VARCHAR(254) NOT NULL,
      subtotal NUMERIC(12,2) NOT NULL,
      shipping NUMERIC(12,2) NOT NULL DEFAULT 0,
      total NUMERIC(12,2) NOT NULL,
      payment_method VARCHAR(40) NOT NULL,
      payment_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','failed','refunded')),
      order_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (order_status IN ('pending','processing','shipped','completed','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id BIGINT REFERENCES products(id) ON DELETE SET NULL,
      product_name VARCHAR(160) NOT NULL,
      product_type VARCHAR(20) NOT NULL,
      unit_price NUMERIC(12,2) NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      line_total NUMERIC(12,2) NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key VARCHAR(100) PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_products_active ON products(active, id DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
  `);
  const count = await pool.query('SELECT COUNT(*)::int AS n FROM products');
  if (count.rows[0].n === 0) {
    for (const p of seedProducts) await pool.query(
      'INSERT INTO products(name,description,category,type,price,image,stock) VALUES($1,$2,$3,$4,$5,$6,$7)', p
    );
  }
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@naramarketplace.com').toLowerCase();
  const existing = await pool.query('SELECT id FROM users WHERE email=$1', [adminEmail]);
  if (!existing.rowCount) {
    const password = process.env.ADMIN_PASSWORD;
    if (!password || password.length < 12) throw new Error('Set ADMIN_PASSWORD to at least 12 characters before first startup.');
    const hash = await bcrypt.hash(password, 12);
    await pool.query("INSERT INTO users(email,password_hash,role,email_verified) VALUES($1,$2,'admin',TRUE)", [adminEmail, hash]);
    console.log('Initial admin account created:', adminEmail);
  }
  // The configured ADMIN_EMAIL is the only account granted administrator access.
  // This also promotes an existing customer account when its email matches ADMIN_EMAIL.
  await pool.query(
    "UPDATE users SET role = CASE WHEN LOWER(email)=$1 THEN 'admin' ELSE 'customer' END",
    [adminEmail]
  );
  await pool.query("UPDATE users SET email_verified=TRUE WHERE LOWER(email)=$1", [adminEmail]);
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (origin === FRONTEND_ORIGIN || origin === 'http://localhost:3000' || origin === 'http://127.0.0.1:3000')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 250, standardHeaders: true, legacyHeaders: false }));
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many authentication attempts. Please try again later.' } });

const signToken = user => jwt.sign({ id: String(user.id), email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
function auth(req, res, next) {
  const token = req.cookies.nara_token || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sign in required' });
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { return res.status(401).json({ error: 'Session expired. Please sign in again.' }); }
}
function optionalAuth(req, res, next) {
  const token = req.cookies.nara_token || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) { try { req.user = jwt.verify(token, JWT_SECRET); } catch { /* guest checkout remains available */ } }
  next();
}
async function admin(req, res, next) {
  try {
    // Check the current database role on every protected request; do not trust
    // an old JWT role claim if an account's permissions have changed.
    const { rows } = await pool.query('SELECT role FROM users WHERE id=$1', [req.user.id]);
    if (!rows[0] || rows[0].role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    req.user.role = rows[0].role;
    next();
  } catch (error) {
    next(error);
  }
}
const safeUser = u => ({ id: String(u.id), email: u.email, role: u.role });
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const idSchema = z.string().regex(/^\d+$/);

app.get('/', (req, res) => res.json({ service: 'Nara Marketplace API', status: 'running', health: '/api/health' }));

app.get('/api/health', asyncRoute(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, database: 'connected', service: 'Nara Marketplace API' });
}));
app.get('/api/products', asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT id::int AS id,name,description,category,type,price::float AS price,image,stock FROM products WHERE active=TRUE ORDER BY id DESC');
  res.json(rows);
}));

app.post('/api/auth/register', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190), password: z.string().min(10).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid email and a password with at least 10 characters.' });
  const email = parsed.data.email.trim().toLowerCase();
  const hash = await bcrypt.hash(parsed.data.password, 12);
  let user;
  try {
    const result = await pool.query(
      "INSERT INTO users(email,password_hash,email_verified) VALUES($1,$2,FALSE) RETURNING id,email,role",
      [email, hash]
    );
    user = result.rows[0];
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'An account with that email already exists. Try signing in or requesting a new verification code.' });
    throw e;
  }
  try {
    await sendVerificationCode(user.id, email);
  } catch (e) {
    console.error('Verification email send failed:', e);
    return res.status(e.status || 503).json({
      error: `Your account was created, but Resend could not send the verification email. ${e.message || 'Check your Resend configuration and verified sender.'}`,
      email, verificationRequired: true
    });
  }
  res.status(201).json({ verificationRequired: true, email, message: 'Verification code sent. Check your inbox and spam folder.' });
}));

app.post('/api/auth/verify-email', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190), code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your email and the 6-digit verification code.' });
  const email = parsed.data.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
  const user = rows[0];
  if (!user) return res.status(400).json({ error: 'Invalid or expired verification code.' });
  if (user.email_verified) return res.json({ user: safeUser(user), message: 'Email already verified.' });
  if (!user.verification_code_hash || !user.verification_code_expires_at || new Date(user.verification_code_expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Your code has expired. Request a new verification code.' , code: 'CODE_EXPIRED' });
  }
  if (Number(user.verification_code_attempts) >= 5) return res.status(429).json({ error: 'Too many incorrect codes. Request a new verification code.' });
  const submitted = codeDigest(email, parsed.data.code);
  if (submitted !== user.verification_code_hash) {
    await pool.query('UPDATE users SET verification_code_attempts=verification_code_attempts+1 WHERE id=$1', [user.id]);
    return res.status(400).json({ error: 'Incorrect verification code.' });
  }
  const updated = await pool.query(
    `UPDATE users SET email_verified=TRUE, verification_code_hash=NULL,
      verification_code_expires_at=NULL, verification_code_sent_at=NULL, verification_code_attempts=0
     WHERE id=$1 RETURNING id,email,role`, [user.id]
  );
  setAuthCookie(res, updated.rows[0]);
  res.json({ user: safeUser(updated.rows[0]), message: 'Email verified successfully.' });
}));

app.post('/api/auth/resend-verification', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid email address.' });
  const email = parsed.data.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT id,email,email_verified,verification_code_sent_at FROM users WHERE email=$1', [email]);
  const user = rows[0];
  if (!user) return res.json({ message: 'If the account exists and needs verification, a new code will be sent.' });
  if (user.email_verified) return res.json({ message: 'This email is already verified. You can sign in.' });
  if (user.verification_code_sent_at) {
    const elapsed = (Date.now() - new Date(user.verification_code_sent_at).getTime()) / 1000;
    if (elapsed < RESEND_WAIT_SECONDS) return res.status(429).json({ error: `Please wait ${Math.ceil(RESEND_WAIT_SECONDS - elapsed)} seconds before requesting another code.` });
  }
  try {
    await sendVerificationCode(user.id, email);
    res.json({ message: 'A new verification code has been sent. Check your inbox and spam folder.' });
  } catch (e) {
    console.error('Resend verification retry failed:', e);
    res.status(e.status || 502).json({ error: `Resend could not send the verification email. ${e.message || 'Check your Resend configuration and verified sender.'}` });
  }
}));

// Request a password-reset code. The response does not reveal whether an email exists.
app.post('/api/auth/forgot-password', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid email address.' });
  const email = parsed.data.email.trim().toLowerCase();
  const { rows } = await pool.query(
    'SELECT id,email,password_reset_code_sent_at FROM users WHERE email=$1',
    [email]
  );
  const user = rows[0];
  if (!user) return res.json({ message: 'If an account exists for this email, a reset code will be sent.' });
  if (user.password_reset_code_sent_at) {
    const elapsed = (Date.now() - new Date(user.password_reset_code_sent_at).getTime()) / 1000;
    if (elapsed < RESEND_WAIT_SECONDS) {
      return res.status(429).json({ error: `Please wait ${Math.ceil(RESEND_WAIT_SECONDS - elapsed)} seconds before requesting another reset code.` });
    }
  }
  await sendPasswordResetCode(user.id, email);
  res.json({ message: 'If an account exists for this email, a password-reset code has been sent. Check your inbox and spam folder.' });
}));

app.post('/api/auth/reset-password', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({
    email: z.string().email().max(190),
    code: z.string().regex(/^\d{6}$/),
    newPassword: z.string().min(10).max(100)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your email, the 6-digit code, and a new password of at least 10 characters.' });

  const email = parsed.data.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
  const user = rows[0];
  if (!user || !user.password_reset_code_hash || !user.password_reset_code_expires_at) {
    return res.status(400).json({ error: 'Invalid or expired reset code. Request a new code.' });
  }
  if (new Date(user.password_reset_code_expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Your reset code has expired. Request a new code.' });
  }
  if (Number(user.password_reset_code_attempts) >= 5) {
    return res.status(429).json({ error: 'Too many incorrect codes. Request a new reset code.' });
  }
  const submitted = crypto.createHmac('sha256', JWT_SECRET)
    .update(`password-reset:${email}:${parsed.data.code}`).digest('hex');
  const expected = Buffer.from(user.password_reset_code_hash, 'hex');
  const actual = Buffer.from(submitted, 'hex');
  const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!matches) {
    await pool.query('UPDATE users SET password_reset_code_attempts=password_reset_code_attempts+1 WHERE id=$1', [user.id]);
    return res.status(400).json({ error: 'Incorrect reset code.' });
  }
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  await pool.query(
    `UPDATE users SET password_hash=$1, password_reset_code_hash=NULL,
      password_reset_code_expires_at=NULL, password_reset_code_sent_at=NULL,
      password_reset_code_attempts=0 WHERE id=$2`,
    [passwordHash, user.id]
  );
  res.json({ message: 'Password updated successfully. You can now sign in with your new password.' });
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190), password: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your email and password.' });
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [parsed.data.email.trim().toLowerCase()]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) return res.status(401).json({ error: 'Incorrect email or password.' });
  if (!user.email_verified) return res.status(403).json({ error: 'Please verify your email before signing in. You can request a new code below.', code: 'EMAIL_NOT_VERIFIED', email: user.email });
  setAuthCookie(res, user);
  res.json({ user: safeUser(user) });
}));
app.post('/api/auth/logout', (req, res) => res.clearCookie('nara_token', { httpOnly: true, sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax', secure: process.env.NODE_ENV === 'production', path: '/' }).json({ ok: true }));
app.get('/api/auth/me', auth, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT id,email,role,email_verified FROM users WHERE id=$1', [req.user.id]);
  if (!rows[0] || !rows[0].email_verified) return res.status(401).json({ error: 'Please sign in again.' });
  res.json({ user: safeUser(rows[0]) });
}));

app.post('/api/orders', optionalAuth, asyncRoute(async (req, res) => {
  const schema = z.object({
    customerName: z.string().min(2).max(120), email: z.string().email().max(254),
    paymentMethod: z.enum(['cash_on_delivery','aba_khqr','bank_transfer','paypal','stripe']),
    items: z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(50) })).min(1).max(50)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Check your checkout details and cart.' });
  const quantities = new Map();
  for (const item of parsed.data.items) quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
  if ([...quantities.values()].some(q => q > 50)) return res.status(400).json({ error: 'Maximum quantity per product is 50.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orderItems = [];
    let subtotal = 0;
    for (const [productId, quantity] of quantities) {
      const { rows } = await client.query('SELECT id,name,price::numeric AS price,type,stock,active FROM products WHERE id=$1 FOR UPDATE', [productId]);
      const p = rows[0];
      if (!p || !p.active) throw Object.assign(new Error('A product in your cart is no longer available.'), { status: 400 });
      if (p.type === 'physical' && p.stock < quantity) throw Object.assign(new Error(`Insufficient stock for ${p.name}.`), { status: 400 });
      const unitPrice = Number(p.price);
      const lineTotal = Number((unitPrice * quantity).toFixed(2));
      orderItems.push({ productId: p.id, name: p.name, unitPrice, quantity, type: p.type, lineTotal });
      subtotal += lineTotal;
      if (p.type === 'physical') await client.query('UPDATE products SET stock=stock-$1 WHERE id=$2', [quantity, productId]);
    }
    subtotal = Number(subtotal.toFixed(2));
    const shipping = orderItems.some(x => x.type === 'physical') ? 3.50 : 0;
    const total = Number((subtotal + shipping).toFixed(2));
    const orderResult = await client.query(
      `INSERT INTO orders(user_id,customer_name,email,subtotal,shipping,total,payment_method)
       VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [req.user?.id || null, parsed.data.customerName, parsed.data.email.toLowerCase(), subtotal, shipping, total, parsed.data.paymentMethod]
    );
    const orderId = orderResult.rows[0].id;
    for (const item of orderItems) await client.query(
      `INSERT INTO order_items(order_id,product_id,product_name,product_type,unit_price,quantity,line_total)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [orderId, item.productId, item.name, item.type, item.unitPrice, item.quantity, item.lineTotal]
    );
    await client.query('COMMIT');
    res.status(201).json({ orderId: Number(orderId), total, paymentStatus: 'pending', message: 'Order received. Payment instructions will be confirmed by the store.' });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  } finally { client.release(); }
}));

app.get('/api/orders/mine', auth, asyncRoute(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT o.id,o.customer_name,o.email,o.subtotal::float,o.shipping::float,o.total::float,o.payment_method,o.payment_status,o.order_status,o.created_at,
      COALESCE(json_agg(json_build_object('name',i.product_name,'quantity',i.quantity,'unitPrice',i.unit_price::float,'lineTotal',i.line_total::float)) FILTER (WHERE i.id IS NOT NULL),'[]') AS items
     FROM orders o LEFT JOIN order_items i ON i.order_id=o.id WHERE o.user_id=$1 GROUP BY o.id ORDER BY o.created_at DESC`, [req.user.id]
  );
  res.json(rows);
}));

app.get('/api/admin/summary', auth, admin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query(`SELECT (SELECT COUNT(*) FROM products)::int AS products,(SELECT COUNT(*) FROM orders)::int AS orders,
    COALESCE((SELECT SUM(total) FROM orders WHERE payment_status='paid'),0)::float AS revenue`);
  res.json(rows[0]);
}));
app.get('/api/admin/orders', auth, admin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT id,customer_name,email,total::float,payment_method,payment_status,order_status,created_at FROM orders ORDER BY id DESC LIMIT 100');
  res.json(rows);
}));
app.get('/api/admin/orders/:id/items', auth, admin, asyncRoute(async (req, res) => {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid order ID.' });
  const { rows } = await pool.query('SELECT product_name,product_type,unit_price::float,quantity,line_total::float FROM order_items WHERE order_id=$1 ORDER BY id', [req.params.id]);
  res.json(rows);
}));
app.patch('/api/admin/orders/:id', auth, admin, asyncRoute(async (req, res) => {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid order ID.' });
  const parsed = z.object({ orderStatus: z.enum(['pending','processing','shipped','completed','cancelled']), paymentStatus: z.enum(['pending','paid','failed','refunded']) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid order status.' });
  const { rowCount } = await pool.query('UPDATE orders SET order_status=$1,payment_status=$2 WHERE id=$3', [parsed.data.orderStatus, parsed.data.paymentStatus, req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Order not found' });
  res.json({ ok: true });
}));
app.get('/api/admin/products', auth, admin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT id::int AS id,name,description,category,type,price::float,image,stock,active FROM products ORDER BY id DESC');
  res.json(rows);
}));
app.post('/api/admin/products', auth, admin, asyncRoute(async (req, res) => {
  const p = z.object({ name:z.string().min(2).max(160), description:z.string().max(2000).default(''), category:z.string().min(2).max(80), type:z.enum(['physical','digital']), price:z.number().min(0), image:z.string().max(2000).default(''), stock:z.number().int().min(0).default(0) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Invalid product details.' });
  const { rows } = await pool.query('INSERT INTO products(name,description,category,type,price,image,stock) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id', Object.values(p.data));
  res.status(201).json({ id: Number(rows[0].id) });
}));
app.patch('/api/admin/products/:id', auth, admin, asyncRoute(async (req, res) => {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid product ID.' });
  const p = z.object({ name:z.string().min(2).max(160), description:z.string().max(2000), category:z.string().min(2).max(80), type:z.enum(['physical','digital']), price:z.number().min(0), image:z.string().max(2000), stock:z.number().int().min(0), active:z.boolean() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: 'Invalid product details.' });
  const v = p.data;
  const { rowCount } = await pool.query('UPDATE products SET name=$1,description=$2,category=$3,type=$4,price=$5,image=$6,stock=$7,active=$8 WHERE id=$9', [v.name,v.description,v.category,v.type,v.price,v.image,v.stock,v.active,req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Product not found' });
  res.json({ ok: true });
}));
app.delete('/api/admin/products/:id', auth, admin, asyncRoute(async (req, res) => {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid product ID.' });
  const { rowCount } = await pool.query('UPDATE products SET active=FALSE WHERE id=$1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Product not found' });
  res.json({ ok: true });
}));
app.get('/api/admin/settings', auth, admin, (req, res) => res.json({ storeName:process.env.STORE_NAME||'Nara Marketplace', currency:process.env.CURRENCY||'USD', paymentMethods:['Cash on Delivery','ABA / KHQR (manual confirmation)','Bank transfer (manual confirmation)','PayPal (integration required)','Stripe (integration required)'] }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: process.env.NODE_ENV === 'production' && !err.status ? 'Internal server error' : err.message });
});

initializeDatabase().then(() => {
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nara Marketplace listening on port ${PORT}`);
  });
  const shutdown = () => server.close(async () => { await pool.end(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}).catch(err => { console.error('Database initialization failed:', err); process.exit(1); });








