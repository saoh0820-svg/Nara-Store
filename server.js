
require("dotenv").config();

const express = require("express");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { z } = require("zod");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters.");
}

if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD in .env");
}

const db = new Database("nara-marketplace.db");

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

app.use(helmet({
  contentSecurityPolicy: false
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use("/api/auth", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.use(express.static(path.join(__dirname, "public")));

// DATABASE

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  category TEXT NOT NULL,
  price REAL NOT NULL,
  image TEXT DEFAULT '',
  type TEXT NOT NULL DEFAULT 'physical',
  stock INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  customer_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT DEFAULT '',
  items TEXT NOT NULL,
  subtotal REAL NOT NULL,
  shipping REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  order_status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// SEED PRODUCTS

const productCount = db.prepare(
  "SELECT COUNT(*) AS count FROM products"
).get().count;

if (productCount === 0) {
  const insert = db.prepare(`
    INSERT INTO products
    (name, description, category, price, image, type, stock)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const products = [
    [
      "Minimal Leather Wallet",
      "A timeless everyday leather wallet.",
      "Accessories",
      29.00,
      "https://images.unsplash.com/photo-1627123424574-724758594e93?w=900",
      "physical",
      25
    ],
    [
      "Classic Wristwatch",
      "A refined watch for everyday style.",
      "Accessories",
      89.00,
      "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=900",
      "physical",
      12
    ],
    [
      "Premium Headphones",
      "Comfortable headphones with rich sound.",
      "Electronics",
      119.00,
      "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=900",
      "physical",
      8
    ],
    [
      "Digital Business Planner",
      "A digital planner for organizing your work.",
      "Digital Goods",
      12.00,
      "https://images.unsplash.com/photo-1517842645767-c639042777db?w=900",
      "digital",
      999
    ]
  ];

  const transaction = db.transaction((items) => {
    for (const item of items) insert.run(...item);
  });

  transaction(products);
}

// ADMIN ACCOUNT

async function createAdmin() {
  const existing = db.prepare(
    "SELECT id FROM users WHERE email = ?"
  ).get(ADMIN_EMAIL.toLowerCase());

  if (!existing) {
    const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 12);

    db.prepare(`
      INSERT INTO users (name, email, password, role)
      VALUES (?, ?, ?, 'admin')
    `).run(
      "Nara Administrator",
      ADMIN_EMAIL.toLowerCase(),
      passwordHash
    );

    console.log("Admin account created.");
  }
}

// AUTH HELPERS

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function setAuthCookie(res, token) {
  res.cookie("nara_token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function authenticate(req, res, next) {
  const token = req.cookies.nara_token;

  if (!token) {
    return res.status(401).json({
      error: "Please sign in."
    });
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({
      error: "Session expired. Please sign in again."
    });
  }
}

function adminOnly(req, res, next) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      error: "Administrator access required."
    });
  }

  next();
}

function cleanUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role
  };
}

// HEALTH

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    name: "Nara Marketplace API",
    version: "1.0.0"
  });
});

// PRODUCTS

app.get("/api/products", (req, res) => {
  const products = db.prepare(`
    SELECT id, name, description, category, price,
           image, type, stock
    FROM products
    WHERE active = 1
    ORDER BY id DESC
  `).all();

  res.json(products);
});

// REGISTER

app.post("/api/auth/register", async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().email().max(150),
    password: z.string().min(10).max(100)
  });

  const parsed = schema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Please provide valid registration details."
    });
  }

  const { name, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();

  const existing = db.prepare(
    "SELECT id FROM users WHERE email = ?"
  ).get(normalizedEmail);

  if (existing) {
    return res.status(409).json({
      error: "This email is already registered."
    });
  }

  try {
    const hash = await bcrypt.hash(password, 12);

    const result = db.prepare(`
      INSERT INTO users (name, email, password)
      VALUES (?, ?, ?)
    `).run(name, normalizedEmail, hash);

    const user = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(result.lastInsertRowid);

    setAuthCookie(res, createToken(user));

    res.status(201).json({
      user: cleanUser(user)
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Registration failed."
    });
  }
});

// LOGIN

app.post("/api/auth/login", async (req, res) => {
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1).max(100)
  });

  const parsed = schema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid email or password."
    });
  }

  const user = db.prepare(
    "SELECT * FROM users WHERE email = ?"
  ).get(parsed.data.email.toLowerCase());

  if (!user || !(await bcrypt.compare(
    parsed.data.password,
    user.password
  ))) {
    return res.status(401).json({
      error: "Incorrect email or password."
    });
  }

  setAuthCookie(res, createToken(user));

  res.json({
    user: cleanUser(user)
  });
});

// LOGOUT

app.post("/api/auth/logout", (req, res) => {
  res.clearCookie("nara_token", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax"
  });

  res.json({ success: true });
});

// CURRENT USER

app.get("/api/auth/me", authenticate, (req, res) => {
  const user = db.prepare(
    "SELECT * FROM users WHERE id = ?"
  ).get(req.user.id);

  if (!user) {
    return res.status(401).json({
      error: "Account not found."
    });
  }

  res.json({
    user: cleanUser(user)
  });
});

// CREATE ORDER

app.post("/api/orders", async (req, res) => {
  const schema = z.object({
    customerName: z.string().trim().min(2).max(100),
    email: z.string().email().max(150),
    phone: z.string().trim().min(5).max(30),
    address: z.string().max(500).optional().default(""),
    paymentMethod: z.enum([
      "cash_on_delivery",
      "aba_khqr",
      "bank_transfer",
      "paypal",
      "stripe"
    ]),
    items: z.array(z.object({
      productId: z.coerce.number().int().positive(),
      quantity: z.coerce.number().int().min(1).max(100)
    })).min(1).max(50)
  });

  const parsed = schema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid order details."
    });
  }

  const data = parsed.data;
  const user = (() => {
    try {
      return jwt.verify(req.cookies.nara_token, JWT_SECRET);
    } catch {
      return null;
    }
  })();

  try {
    const createOrder = db.transaction(() => {
      let subtotal = 0;
      let hasPhysical = false;
      const orderItems = [];

      for (const item of data.items) {
        const product = db.prepare(`
          SELECT * FROM products
          WHERE id = ? AND active = 1
        `).get(item.productId);

        if (!product) {
          throw new Error("A product is no longer available.");
        }

        if (product.type === "physical") {
          hasPhysical = true;

          if (product.stock < item.quantity) {
            throw new Error(
              `${product.name} does not have enough stock.`
            );
          }
        }

        subtotal += product.price * item.quantity;

        orderItems.push({
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity: item.quantity,
          type: product.type
        });
      }

      const shipping = hasPhysical ? 3.50 : 0;
      const total = Number((subtotal + shipping).toFixed(2));

      for (const item of orderItems) {
        if (item.type === "physical") {
          db.prepare(`
            UPDATE products
            SET stock = stock - ?
            WHERE id = ? AND stock >= ?
          `).run(item.quantity, item.productId, item.quantity);
        }
      }

      const result = db.prepare(`
        INSERT INTO orders (
          user_id, customer_name, email, phone,
          address, items, subtotal, shipping, total,
          payment_method
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        user?.id || null,
        data.customerName,
        data.email.toLowerCase(),
        data.phone,
        data.address,
        JSON.stringify(orderItems),
        Number(subtotal.toFixed(2)),
        shipping,
        total,
        data.paymentMethod
      );

      return {
        orderId: result.lastInsertRowid,
        subtotal,
        shipping,
        total
      };
    });

    const order = createOrder();

    res.status(201).json({
      success: true,
      message: "Your order has been received.",
      ...order
    });
  } catch (error) {
    res.status(400).json({
      error: error.message || "Unable to create order."
    });
  }
});

// ADMIN SUMMARY

app.get(
  "/api/admin/summary",
  authenticate,
  adminOnly,
  (req, res) => {
    const products = db.prepare(`
      SELECT COUNT(*) AS count
      FROM products WHERE active = 1
    `).get().count;

    const orders = db.prepare(`
      SELECT COUNT(*) AS count FROM orders
    `).get().count;

    const pending = db.prepare(`
      SELECT COUNT(*) AS count
      FROM orders WHERE order_status = 'pending'
    `).get().count;

    const revenue = db.prepare(`
      SELECT COALESCE(SUM(total), 0) AS total
      FROM orders WHERE payment_status = 'paid'
    `).get().total;

    res.json({
      products,
      orders,
      pending,
      revenue
    });
  }
);

// ADMIN ORDERS

app.get(
  "/api/admin/orders",
  authenticate,
  adminOnly,
  (req, res) => {
    const orders = db.prepare(`
      SELECT * FROM orders
      ORDER BY id DESC
    `).all();

    res.json(orders.map(order => ({
      ...order,
      items: JSON.parse(order.items)
    })));
  }
);

// UPDATE ORDER

app.patch(
  "/api/admin/orders/:id",
  authenticate,
  adminOnly,
  (req, res) => {
    const schema = z.object({
      orderStatus: z.enum([
        "pending",
        "processing",
        "shipped",
        "completed",
        "cancelled"
      ]).optional(),
      paymentStatus: z.enum([
        "pending",
        "paid",
        "failed",
        "refunded"
      ]).optional()
    });

    const parsed = schema.safeParse(req.body);

    if (!parsed.success ||
        Object.keys(parsed.data || {}).length === 0) {
      return res.status(400).json({
        error: "Invalid order update."
      });
    }

    const order = db.prepare(
      "SELECT id FROM orders WHERE id = ?"
    ).get(req.params.id);

    if (!order) {
      return res.status(404).json({
        error: "Order not found."
      });
    }

    if (parsed.data.orderStatus) {
      db.prepare(`
        UPDATE orders SET order_status = ? WHERE id = ?
      `).run(parsed.data.orderStatus, req.params.id);
    }

    if (parsed.data.paymentStatus) {
      db.prepare(`
        UPDATE orders SET payment_status = ? WHERE id = ?
      `).run(parsed.data.paymentStatus, req.params.id);
    }

    res.json({ success: true });
  }
);

// ADMIN CREATE PRODUCT

app.post(
  "/api/admin/products",
  authenticate,
  adminOnly,
  (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(150),
      description: z.string().max(2000).optional().default(""),
      category: z.string().trim().min(2).max(80),
      price: z.coerce.number().positive().max(1000000),
      image: z.string().max(2000).optional().default(""),
      type: z.enum(["physical", "digital"]),
      stock: z.coerce.number().int().min(0).max(1000000).default(0)
    });

    const parsed = schema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid product details."
      });
    }

    const data = parsed.data;

    const result = db.prepare(`
      INSERT INTO products (
        name, description, category,
        price, image, type, stock
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.name,
      data.description,
      data.category,
      data.price,
      data.image,
      data.type,
      data.stock
    );

    res.status(201).json({
      success: true,
      productId: result.lastInsertRowid
    });
  }
);

// ADMIN UPDATE PRODUCT

app.patch(
  "/api/admin/products/:id",
  authenticate,
  adminOnly,
  (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(150).optional(),
      description: z.string().max(2000).optional(),
      category: z.string().trim().min(2).max(80).optional(),
      price: z.coerce.number().positive().max(1000000).optional(),
      image: z.string().max(2000).optional(),
      type: z.enum(["physical", "digital"]).optional(),
      stock: z.coerce.number().int().min(0).max(1000000).optional(),
      active: z.coerce.boolean().optional()
    });

    const parsed = schema.safeParse(req.body);

    if (!parsed.success || Object.keys(parsed.data || {}).length === 0) {
      return res.status(400).json({
        error: "Invalid product update."
      });
    }

    const fields = Object.keys(parsed.data);
    const values = Object.values(parsed.data);

    const sql = `
      UPDATE products
      SET ${fields.map(field => `${field} = ?`).join(", ")}
      WHERE id = ?
    `;

    const result = db.prepare(sql).run(
      ...values,
      req.params.id
    );

    if (!result.changes) {
      return res.status(404).json({
        error: "Product not found."
      });
    }

    res.json({ success: true });
  }
);

// ADMIN DELETE PRODUCT

app.delete(
  "/api/admin/products/:id",
  authenticate,
  adminOnly,
  (req, res) => {
    const result = db.prepare(`
      UPDATE products SET active = 0 WHERE id = ?
    `).run(req.params.id);

    if (!result.changes) {
      return res.status(404).json({
        error: "Product not found."
      });
    }

    res.json({ success: true });
  }
);

// ADMIN SETTINGS

app.get(
  "/api/admin/settings",
  authenticate,
  adminOnly,
  (req, res) => {
    const settings = db.prepare(
      "SELECT key, value FROM settings"
    ).all();

    res.json(Object.fromEntries(
      settings.map(item => [item.key, item.value])
    ));
  }
);

// FRONTEND ROUTE

app.get("*", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// ERROR HANDLER

app.use((err, req, res, next) => {
  console.error(err);

  res.status(500).json({
    error: "Internal server error."
  });
});

// START SERVER

createAdmin().then(() => {
  app.listen(PORT, () => {
    console.log(`Nara Marketplace running on port ${PORT}`);
  });
}).catch(error => {
  console.error("Startup failed:", error);
  process.exit(1);
});
