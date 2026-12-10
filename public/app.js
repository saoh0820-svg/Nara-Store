
const $ = selector => document.querySelector(selector);

let products = [];
let cart = JSON.parse(localStorage.getItem("nara_cart") || "[]");
let user = null;
let category = "All";
let authMode = "login";

const money = n => "$" + Number(n).toFixed(2);

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Request failed");
  }

  return data;
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");

  setTimeout(() => {
    element.classList.remove("show");
  }, 2600);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

/* Products */

async function loadProducts() {
  products = await api("/api/products");
  renderProducts();
}

function renderProducts() {
  const query = $("#search").value.toLowerCase();

  const filtered = products.filter(product => {
    const matchesCategory =
      category === "All" || product.category === category;

    const text = (
      product.name + " " +
      product.description + " " +
      product.category
    ).toLowerCase();

    return matchesCategory && text.includes(query);
  });

  $("#products").innerHTML = filtered.length
    ? filtered.map(product => `
      <article class="product">
        <img
          src="${escapeHTML(product.image || "https://placehold.co/700x500?text=Nara")}"
          alt="${escapeHTML(product.name)}"
          onerror="this.src='https://placehold.co/700x500?text=Nara'">

        <div class="product-meta">
          <small>
            ${escapeHTML(product.category)}
            · ${product.type === "digital" ? "Digital" : "Physical"}
          </small>

          <h3>${escapeHTML(product.name)}</h3>

          <p class="product-desc">
            ${escapeHTML(product.description)}
          </p>

          <div class="product-bottom">
            <span class="price">${money(product.price)}</span>

            <button class="add" data-add="${product.id}">
              Add to bag +
            </button>
          </div>
        </div>
      </article>
    `).join("")
    : "<p class='hint'>No products found.</p>";
}

$("#products").addEventListener("click", event => {
  const button = event.target.closest("[data-add]");
  if (!button) return;

  const id = Number(button.dataset.add);
  const item = cart.find(product => product.id === id);

  if (item) {
    item.qty++;
  } else {
    cart.push({ id, qty: 1 });
  }

  saveCart();
  toast("Added to your bag");
});

$("#search").addEventListener("input", renderProducts);

$("#filters").addEventListener("click", event => {
  const button = event.target.closest("[data-cat]");
  if (!button) return;

  category = button.dataset.cat;

  $("#filters").querySelectorAll("button").forEach(item => {
    item.classList.toggle("selected", item === button);
  });

  renderProducts();
});

/* Cart */

function saveCart() {
  localStorage.setItem("nara_cart", JSON.stringify(cart));
  renderCart();
}

function renderCart() {
  const count = cart.reduce((sum, item) => sum + item.qty, 0);
  $("#cartCount").textContent = count;

  let subtotal = 0;

  $("#cartLines").innerHTML = cart.length
    ? cart.map(item => {
      const product = products.find(p => p.id === item.id);
      if (!product) return "";

      subtotal += product.price * item.qty;

      return `
        <div class="cart-line">
          <div>
            <b>${escapeHTML(product.name)}</b>
            <small>${money(product.price)} each</small>
          </div>

          <div class="qty">
            <button data-qty="${product.id}" data-delta="-1">−</button>
            ${item.qty}
            <button data-qty="${product.id}" data-delta="1">+</button>
          </div>
        </div>
      `;
    }).join("")
    : "<p class='hint'>Your bag is currently empty.</p>";

  $("#subtotal").textContent = money(subtotal);
  $("#checkoutBtn").disabled = !cart.length;
}

$("#cartLines").addEventListener("click", event => {
  const button = event.target.closest("[data-qty]");
  if (!button) return;

  const item = cart.find(
    product => product.id === Number(button.dataset.qty)
  );

  if (item) {
    item.qty += Number(button.dataset.delta);
  }

  cart = cart.filter(item => item.qty > 0);
  saveCart();
});

$("#cartBtn").addEventListener("click", () => {
  renderCart();
  openShade("cartShade");
});

$("#checkoutBtn").addEventListener("click", () => {
  if (!cart.length) return;

  $("#checkout").classList.remove("hidden");
  $("#checkout").scrollIntoView({ behavior: "smooth" });
});

/* Checkout */

$("#orderForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = new FormData(event.target);

  try {
    const result = await api("/api/orders", {
      method: "POST",
      body: JSON.stringify({
        customerName: form.get("customerName"),
        email: form.get("email"),
        paymentMethod: form.get("paymentMethod"),
        items: cart.map(item => ({
          productId: item.id,
          quantity: item.qty
        }))
      })
    });

    cart = [];
    saveCart();

    closeShade("cartShade");
    event.target.reset();

    $("#checkout").classList.add("hidden");

    toast(
      `Order #${result.orderId} received · ${money(result.total)}`
    );

    await loadProducts();

  } catch (error) {
    toast(error.message);
  }
});

/* Authentication */

function openShade(id) {
  $("#" + id).classList.add("open");
}

function closeShade(id) {
  $("#" + id).classList.remove("open");
}

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => {
    closeShade(button.dataset.close);
  });
});

$("#cartShade").addEventListener("click", event => {
  if (event.target.id === "cartShade") {
    closeShade("cartShade");
  }
});

$("#authShade").addEventListener("click", event => {
  if (event.target.id === "authShade") {
    closeShade("authShade");
  }
});

function showAuth() {
  $("#authTitle").textContent =
    authMode === "login" ? "Welcome back" : "Create your account";

  $("#authSubmit").textContent =
    authMode === "login" ? "Sign in" : "Create account";

  $("#toggleAuth").textContent =
    authMode === "login"
      ? "Create an account"
      : "I already have an account";

  $("#authMessage").textContent = "";

  openShade("authShade");
}

$("#accountBtn").addEventListener("click", async () => {
  try {
    const result = await api("/api/auth/me");
    user = result.user;

    if (user.role === "admin") {
      await openAdmin();
    } else {
      toast("Signed in as " + user.email);
    }

  } catch {
    authMode = "login";
    showAuth();
  }
});

$("#toggleAuth").addEventListener("click", () => {
  authMode = authMode === "login" ? "register" : "login";
  showAuth();
});

$("#authForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = new FormData(event.target);

  try {
    const result = await api("/api/auth/" + authMode, {
      method: "POST",
      body: JSON.stringify({
        email: form.get("email"),
        password: form.get("password")
      })
    });

    user = result.user;

    closeShade("authShade");

    $("#accountBtn").textContent =
      user.role === "admin" ? "Dashboard" : "Account";

    toast("Welcome, " + user.email);

    if (user.role === "admin") {
      await openAdmin();
    }

  } catch (error) {
    $("#authMessage").textContent = error.message;
  }
});

/* Logout */

$("#accountBtn").addEventListener("contextmenu", async event => {
  event.preventDefault();

  try {
    await api("/api/auth/logout", { method: "POST" });

    user = null;
    $("#accountBtn").textContent = "Sign in";

    toast("Signed out");

  } catch (error) {
    toast(error.message);
  }
});

/* Admin dashboard */

async function openAdmin() {
  try {
    const [summary, orders, allProducts] = await Promise.all([
      api("/api/admin/summary"),
      api("/api/admin/orders"),
      api("/api/products")
    ]);

    $("#adminPage").classList.remove("hidden");

    $("#metrics").innerHTML = [
      ["Products", summary.products],
      ["Orders", summary.orders],
      ["Paid revenue", money(summary.revenue)]
    ].map(item => `
      <div class="metric">
        <small>${item[0]}</small>
        <strong>${item[1]}</strong>
      </div>
    `).join("");

    $("#adminOrders").innerHTML = orders.length
      ? orders.map(order => `
        <div class="admin-row">
          <span>
            <b>#${order.id} ${escapeHTML(order.customer_name)}</b>
            <br>
            ${escapeHTML(order.email)}
            · ${money(order.total)}
            <br>
            <small>
              ${escapeHTML(order.payment_method)}
              / ${order.payment_status}
              / ${order.order_status}
            </small>
          </span>

          <select data-order="${order.id}">
            ${["pending","processing","shipped","completed","cancelled"]
              .map(status => `
                <option ${order.order_status === status ? "selected" : ""}>
                  ${status}
                </option>
              `).join("")}
          </select>

          <button data-paid="${order.id}">Mark paid</button>
        </div>
      `).join("")
      : "No orders yet.";

    $("#adminProducts").innerHTML = allProducts.map(product => `
      <div class="admin-row">
        <span>
          <b>${escapeHTML(product.name)}</b>
          <br>
          ${money(product.price)}
          · ${escapeHTML(product.category)}
          · stock ${product.stock}
        </span>

        <button data-delete="${product.id}">Archive</button>
      </div>
    `).join("");

  } catch (error) {
    toast(error.message);

    if (error.message.includes("Sign in")) {
      showAuth();
    }
  }
}

$("#backStore").addEventListener("click", () => {
  $("#adminPage").classList.add("hidden");
});

/* Add product */

$("#productForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = new FormData(event.target);

  const product = {
    name: form.get("name"),
    description: form.get("description"),
    category: form.get("category"),
    type: form.get("type"),
    price: Number(form.get("price")),
    image: form.get("image"),
    stock: Number(form.get("stock"))
  };

  try {
    await api("/api/admin/products", {
      method: "POST",
      body: JSON.stringify(product)
    });

    event.target.reset();

    toast("Product added");

    await loadProducts();
    await openAdmin();

  } catch (error) {
    toast(error.message);
  }
});

/* Archive products */

$("#adminProducts").addEventListener("click", async event => {
  const button = event.target.closest("[data-delete]");
  if (!button) return;

  if (!confirm("Archive this product?")) return;

  try {
    await api("/api/admin/products/" + button.dataset.delete, {
      method: "DELETE"
    });

    toast("Product archived");

    await loadProducts();
    await openAdmin();

  } catch (error) {
    toast(error.message);
  }
});

/* Update order status */

$("#adminOrders").addEventListener("change", async event => {
  const select = event.target.closest("[data-order]");
  if (!select) return;

  try {
    await api("/api/admin/orders/" + select.dataset.order, {
      method: "PATCH",
      body: JSON.stringify({
        orderStatus: select.value,
        paymentStatus: "pending"
      })
    });

    toast("Order status updated");

  } catch (error) {
    toast(error.message);
  }
});

/* Mark payment as paid */

$("#adminOrders").addEventListener("click", async event => {
  const button = event.target.closest("[data-paid]");
  if (!button) return;

  const row = button.closest(".admin-row");
  const select = row.querySelector("[data-order]");

  try {
    await api("/api/admin/orders/" + button.dataset.paid, {
      method: "PATCH",
      body: JSON.stringify({
        orderStatus: select.value,
        paymentStatus: "paid"
      })
    });

    toast("Payment marked paid");

    await openAdmin();

  } catch (error) {
    toast(error.message);
  }
});

/* Initialize */

(async function initialize() {
  try {
    await loadProducts();
    renderCart();

    const result = await api("/api/auth/me");
    user = result.user;

    $("#accountBtn").textContent =
      user.role === "admin" ? "Dashboard" : "Account";

  } catch (error) {
    console.warn("Nara initialization:", error.message);
  }
})();
