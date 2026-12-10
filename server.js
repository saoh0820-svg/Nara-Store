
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
const fs = require("fs");

// =====================================================
// CONFIGURATION
// =====================================================

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be at least 32 characters.");
}

if (!ADMIN_EMAIL || !z.string().email().safeParse(ADMIN_EMAIL).success) {
  throw new Error("Set a valid ADMIN_EMAIL in your environment variables.");
}

if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
  throw new Error("ADMIN_PASSWORD must be at least 12 characters.");
}

// Render persistent disk example:
// DB_PATH=/var/data/nara-marketplace.db

const DB_PATH =
  process.env.DB_PATH ||
  path.join(__dirname, "data", "nara-marketplace.db");

fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), {
  recursive: true
});

const db = new Database(DB_PATH);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

// Render runs behind a reverse proxy.
app.set("trust proxy", 1);

// =====================================================
// MIDDLEWARE
// =====================================================

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({
  limit: "1mb"
}));

app.use(express.urlencoded({
  extended: false,
  limit: "1mb"
}));

app.use(cookieParser());

app.use("/api/auth", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.use("/api/orders", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false
}));

app.use(express.static(path.join(__dirname, "public")));

// =====================================================
// DATABASE TABLES
// =====================================================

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

// =====================================================
// SEED PRODUCTS
// =====================================================

const productCount = db.prepare(
  "SELECT COUNT(*) AS count FROM products"
).get().count;

if (productCount === 0) {
  const insertProduct = db.prepare(`
    INSERT INTO products (
      name, description, category,
      price, image, type, stock
    )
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

  const seed = db.transaction(() => {
    for (const product of products) {
      insertProduct.run(...product);
    }
  });

  seed();
}

// =====================================================
// ADMIN ACCOUNT
// =====================================================

async function createAdmin() {
  let admin = db.prepare(
    "SELECT * FROM users WHERE email = ?"
  ).get(ADMIN_EMAIL);

  if (!admin) {
    const passwordHash = await bcrypt.hash(ADMIN_PASSWORD, 12);

    const result = db.prepare(`
      INSERT INTO users (name, email, password, role)
      VALUES (?, ?, ?, 'admin')
    `).run(
      "Nara Administrator",
      ADMIN_EMAIL,
      passwordHash
    );

    console.log("Admin account created.");

    admin = db.prepare(
      "SELECT * FROM users WHERE id = ?"
    ).get(result.lastInsertRowid);
  } else if (admin.role !== "admin") {
    // Promote the configured admin email.
    db.prepare(`
      UPDATE users SET role = 'admin' WHERE id = ?
    `).run(admin.id);

    console.log("Configured admin account promoted.");
  } else {
    console.log("Admin account already exists.");
  }
}

// =====================================================
// AUTHENTICATION HELPERS
// =====================================================

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role
    },
    JWT_SECRET,
    {
      expiresIn: "7d"
    }
  );
}

function setAuthCookie(res, token) {
  res.cookie("nara_token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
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
  } catch (error) {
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

// =====================================================
// HEALTH CHECK
// =====================================================

app.get("/api/health", (req, res) => {
  try {
    db.prepare("SELECT 1").get();

    res.json({
      status: "ok",
      name: "Nara Marketplace API",
      version: "1.1.0",
      database: "connected"
    });
  } catch (error) {
    console.error("Health check failed:", error.message);

    res.status(503).json({
      status: "error",
      database: "unavailable"
    });
  }
});

// =====================================================
// PRODUCTS
// =====================================================

app.get("/api/products", (req, res, next) => {
  try {
    const products = db.prepare(`
      SELECT id, name, description, category,
             price, image, type, stock
      FROM products
      WHERE active = 1
      ORDER BY id DESC
    `).all();

    res.json(products);
  } catch (error) {
    next(error);
  }
});

// =====================================================
// REGISTER
// =====================================================

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().email().max(150),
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
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({
        error: "This email is already registered."
      });
    }

    next(error);
  }
});

// =====================================================
// LOGIN
// =====================================================

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const schema = z.object({
      email: z.string().trim().email(),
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

    if (
      !user ||
      !(await bcrypt.compare(parsed.data.password, user.password))
    ) {
      return res.status(401).json({
        error: "Incorrect email or password."
      });
    }

    setAuthCookie(res, createToken(user));

    res.json({
      user: cleanUser(user)
    });
  } catch (error) {
    next(error);
  }
});

// =====================================================
// LOGOUT
// =====================================================

app.post("/api/auth/logout", (req, res) => {
  res.clearCookie("nara_token", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });

  res.json({
    success: true
  });
});

// =====================================================
// CURRENT USER
// =====================================================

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

// =====================================================
// CREATE ORDER
// =====================================================

app.post("/api/orders", (req, res, next) => {
  try {
    const schema = z.object({
      customerName: z.string().trim().min(2).max(100),
      email: z.string().trim().email().max(150),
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

    let user = null;

    try {
      if (req.cookies.nara_token) {
        user = jwt.verify(req.cookies.nara_token, JWT_SECRET);
      }
    } catch {
      user = null;
    }

    const createOrder = db.transaction(() => {
      let subtotal = 0;
      let hasPhysical = false;

      const orderItems = [];
      const quantities = new Map();

      // Combine repeated product IDs before checking stock.
      for (const item of data.items) {
        const current =
          quantities.get(item.productId) || 0;

        quantities.set(
          item.productId,
          current + item.quantity
        );
      }

      for (const [productId, quantity] of quantities) {
        const product = db.prepare(`
          SELECT * FROM products
          WHERE id = ? AND active = 1
        `).get(productId);

        if (!product) {
          throw new Error("A product is no longer available.");
        }

        if (product.type === "physical") {
          hasPhysical = true;

          if (product.stock < quantity) {
            throw new Error(
              `${product.name} does not have enough stock.`
            );
          }
        }

        const lineTotal = product.price * quantity;

        subtotal += lineTotal;

        orderItems.push({
          productId: product.id,
          name: product.name,
          price: product.price,
          quantity,
          type: product.type
        });
      }

      subtotal = Number(subtotal.toFixed(2));

      const shipping = hasPhysical ? 3.50 : 0;

      const total = Number(
        (subtotal + shipping).toFixed(2)
      );

      // Deduct stock safely.
      for (const item of orderItems) {
        if (item.type === "physical") {
          const result = db.prepare(`
            UPDATE products
            SET stock = stock - ?
            WHERE id = ? AND active = 1 AND stock >= ?
          `).run(
            item.quantity,
            item.productId,
            item.quantity
          );

          if (result.changes !== 1) {
            throw new Error(
              `${item.name} is no longer available in the requested quantity.`
            );
          }
        }
      }

      const result = db.prepare(`
        INSERT INTO orders (
          user_id,
          customer_name,
          email,
          phone,
          address,
          items,
          subtotal,
          shipping,
          total,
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
        subtotal,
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
    if (error.message?.includes("not available") ||
        error.message?.includes("enough stock")) {
      return res.status(400).json({
        error: error.message
      });
    }

    next(error);
  }
});

// =====================================================
// ADMIN SUMMARY
// =====================================================

app.get(
  "/api/admin/summary",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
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
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN ORDERS
// =====================================================

app.get(
  "/api/admin/orders",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
      const orders = db.prepare(`
        SELECT * FROM orders
        ORDER BY id DESC
      `).all();

      res.json(orders.map(order => ({
        ...order,
        items: JSON.parse(order.items)
      })));
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN UPDATE ORDER
// =====================================================

app.patch(
  "/api/admin/orders/:id",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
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
      }).refine(
        data => Object.keys(data).length > 0
      );

      const parsed = schema.safeParse(req.body);

      if (!parsed.success) {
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
          UPDATE orders
          SET order_status = ?
          WHERE id = ?
        `).run(
          parsed.data.orderStatus,
          req.params.id
        );
      }

      if (parsed.data.paymentStatus) {
        db.prepare(`
          UPDATE orders
          SET payment_status = ?
          WHERE id = ?
        `).run(
          parsed.data.paymentStatus,
          req.params.id
        );
      }

      res.json({
        success: true
      });
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN CREATE PRODUCT
// =====================================================

app.post(
  "/api/admin/products",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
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
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN UPDATE PRODUCT
// =====================================================

app.patch(
  "/api/admin/products/:id",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(150).optional(),
        description: z.string().max(2000).optional(),
        category: z.string().trim().min(2).max(80).optional(),
        price: z.coerce.number().positive().max(1000000).optional(),
        image: z.string().max(2000).optional(),
        type: z.enum(["physical", "digital"]).optional(),
        stock: z.coerce.number().int().min(0).max(1000000).optional(),
        active: z.boolean().optional()
      }).refine(
        data => Object.keys(data).length > 0
      );

      const parsed = schema.safeParse(req.body);

      if (!parsed.success) {
        return res.status(400).json({
          error: "Invalid product update."
        });
      }

      const fields = Object.keys(parsed.data);
      const values = Object.values(parsed.data);

      const allowedFields = [
        "name",
        "description",
        "category",
        "price",
        "image",
        "type",
        "stock",
        "active"
      ];

      if (!fields.every(field => allowedFields.includes(field))) {
        return res.status(400).json({
          error: "Invalid product field."
        });
      }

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

      res.json({
        success: true
      });
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN DELETE PRODUCT
// =====================================================

app.delete(
  "/api/admin/products/:id",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
      const result = db.prepare(`
        UPDATE products
        SET active = 0
        WHERE id = ?
      `).run(req.params.id);

      if (!result.changes) {
        return res.status(404).json({
          error: "Product not found."
        });
      }

      res.json({
        success: true
      });
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// ADMIN SETTINGS
// =====================================================

app.get(
  "/api/admin/settings",
  authenticate,
  adminOnly,
  (req, res, next) => {
    try {
      const settings = db.prepare(
        "SELECT key, value FROM settings"
      ).all();

      res.json(
        Object.fromEntries(
          settings.map(item => [
            item.key,
            item.value
          ])
        )
      );
    } catch (error) {
      next(error);
    }
  }
);

// =====================================================
// FRONTEND
// =====================================================

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({
      error: "API endpoint not found."
    });
  }

  res.sendFile(
    path.join(__dirname, "public", "index.html"),
    error => {
      if (error) next(error);
    }
  );
});

// =====================================================
// ERROR HANDLER
// =====================================================

app.use((err, req, res, next) => {
  console.error("Application error:", err);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: "Internal server error."
  });
});

// =====================================================
// START SERVER
// =====================================================

async function startServer() {
  try {
    await createAdmin();

    const server = app.listen(PORT, () => {
      console.log("----------------------------------");
      console.log("Nara Marketplace API is running");
      console.log(`Port: ${PORT}`);
      console.log(`Database: ${DB_PATH}`);
      console.log(`Environment: ${process.env.NODE_ENV || "development"}`);
      console.log("----------------------------------");
    });

    function shutdown(signal) {
      console.log(`${signal} received. Shutting down...`);

      server.close(() => {
        try {
          db.close();
        } finally {
          process.exit(0);
        }
      });
    }

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));

  } catch (error) {
    console.error("Server startup failed:", error);
    db.close();
    process.exit(1);
  }
}

startServer();
