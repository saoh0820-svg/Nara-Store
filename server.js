


require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { z } = require('zod');
const path = require('path');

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
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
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
    await pool.query("INSERT INTO users(email,password_hash,role) VALUES($1,$2,'admin')", [adminEmail, hash]);
    console.log('Initial admin account created:', adminEmail);
  }
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 250, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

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
function admin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}
const safeUser = u => ({ id: String(u.id), email: u.email, role: u.role });
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const idSchema = z.string().regex(/^\d+$/);

app.get('/api/health', asyncRoute(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, database: 'connected', service: 'Nara Marketplace API' });
}));
app.get('/api/products', asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT id::int AS id,name,description,category,type,price::float AS price,image,stock FROM products WHERE active=TRUE ORDER BY id DESC');
  res.json(rows);
}));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(190), password: z.string().min(10).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid email and password with at least 10 characters.' });
  const email = parsed.data.email.toLowerCase();
  try {
    const hash = await bcrypt.hash(parsed.data.password, 12);
    const { rows } = await pool.query("INSERT INTO users(email,password_hash) VALUES($1,$2) RETURNING id,email,role", [email, hash]);
    res.cookie('nara_token', signToken(rows[0]), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
    res.status(201).json({ user: safeUser(rows[0]) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'An account with that email already exists.' });
    throw e;
  }
}));
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const parsed = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your email and password.' });
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [parsed.data.email.toLowerCase()]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) return res.status(401).json({ error: 'Incorrect email or password.' });
  res.cookie('nara_token', signToken(user), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 });
  res.json({ user: safeUser(user) });
}));
app.post('/api/auth/logout', (req, res) => res.clearCookie('nara_token', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' }).json({ ok: true }));
app.get('/api/auth/me', auth, (req, res) => res.json({ user: req.user }));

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

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message });
});

initializeDatabase().then(() => {
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nara Marketplace listening on port ${PORT}`);
  });
  const shutdown = () => server.close(async () => { await pool.end(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}).catch(err => { console.error('Database initialization failed:', err); process.exit(1); });
You're using the free version of ChatGPT. Upgrade for advanced models, better memory, and higher-quality image creation.



