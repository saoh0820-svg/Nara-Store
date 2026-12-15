/*
 * NARA STORE - FRONTEND APPLICATION
 * GitHub Pages frontend connected to the Render API.
 */
const API_BASE = "https://nara-store.onrender.com";
const $ = (selector) => document.querySelector(selector);

let products = [];
let cart = JSON.parse(localStorage.getItem("nara_cart") || "[]");
let user = null;
let category = "All";
let authMode = "login";
let pendingEmail = "";

const money = (value) => "$" + Number(value || 0).toFixed(2);

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const response = await fetch(`${API_BASE}${url}`, {
    ...options, credentials: "include", headers
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.code = data.code;
    error.email = data.email;
    error.verificationRequired = data.verificationRequired;
    throw error;
  }
  return data;
}

function toast(message) {
  const element = $("#toast");
  if (!element) return;
  element.textContent = message;
  element.classList.add("show");
  setTimeout(() => element.classList.remove("show"), 2600);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function showPage(page) {
  $("#storefront").classList.toggle("hidden", page !== "store");
  $("#userPage").classList.toggle("hidden", page !== "user");
  $("#adminPage").classList.toggle("hidden", page !== "admin");
  window.scrollTo({ top: 0, behavior: "instant" });
}

async function loadProducts() {
  const result = await api("/api/products");
  products = Array.isArray(result) ? result : (result.products || []);
  renderProducts();
  renderCart();
}

function isTryOnProduct(product) {
  if (!product || product.type === "digital") return false;
  const categoryName = String(product.category || "").toLowerCase();
  return [
    "fashion", "clothing", "apparel", "dress", "shirt", "trouser",
    "jacket", "shoe", "footwear", "glass", "watch", "bag",
    "accessor", "jewelry", "jewellery"
  ].some((word) => categoryName.includes(word));
}

function productCard(product, dashboard = false) {
  return `
    <article class="${dashboard ? "user-product-card" : "product"}">
      <img src="${escapeHTML(product.image || "https://placehold.co/700x500?text=Nara")}"
           alt="${escapeHTML(product.name)}"
           onerror="this.src='https://placehold.co/700x500?text=Nara'">
      <div class="${dashboard ? "user-product-info" : "product-meta"}">
        <small>${escapeHTML(product.category)} · ${product.type === "digital" ? "Digital" : "Physical"}</small>
        <h3>${escapeHTML(product.name)}</h3>
        <p class="product-desc">${escapeHTML(product.description || "")}</p>
        <div class="${dashboard ? "user-product-bottom" : "product-bottom"}">
          <strong class="${dashboard ? "" : "price"}">${money(product.price)}</strong>
          <button class="add" data-add="${Number(product.id)}">Add to bag +</button>
          ${isTryOnProduct(product) ? `<button class="tryon-trigger" data-tryon="${Number(product.id)}" type="button">Try It On</button>` : ""}
        </div>
      </div>
    </article>`;
}

function renderProducts() {
  const query = ($("#search")?.value || "").trim().toLowerCase();
  const filtered = products.filter((product) => {
    const matchesCategory = category === "All" || product.category === category;
    const searchable = `${product.name || ""} ${product.description || ""} ${product.category || ""}`.toLowerCase();
    return matchesCategory && searchable.includes(query);
  });
  const html = filtered.length
    ? filtered.map((product) => productCard(product)).join("")
    : '<p class="hint">No products found. Try another search.</p>';
  if ($("#products")) $("#products").innerHTML = html;
  if ($("#userProducts")) {
    $("#userProducts").innerHTML = products.length
      ? products.map((product) => productCard(product, true)).join("")
      : '<p class="hint">No products are available right now.</p>';
  }
}

function saveCart() {
  localStorage.setItem("nara_cart", JSON.stringify(cart));
  renderCart();
}

function renderCart() {
  if (!$("#cartCount")) return;
  const count = cart.reduce((total, item) => total + Number(item.qty || 0), 0);
  $("#cartCount").textContent = count;
  if ($("#userCartCount")) $("#userCartCount").textContent = count;
  let subtotal = 0;
  $("#cartLines").innerHTML = cart.length ? cart.map((item) => {
    const product = products.find((entry) => Number(entry.id) === Number(item.id));
    if (!product) return "";
    subtotal += Number(product.price) * Number(item.qty);
    return `<div class="cart-line"><div><b>${escapeHTML(product.name)}</b><small>${money(product.price)} each</small></div>
      <div class="qty"><button data-qty="${Number(product.id)}" data-delta="-1">−</button>
      ${Number(item.qty)}<button data-qty="${Number(product.id)}" data-delta="1">+</button></div></div>`;
  }).join("") : '<p class="hint">Your bag is currently empty.</p>';
  $("#subtotal").textContent = money(subtotal);
  $("#checkoutBtn").disabled = cart.length === 0;
}

function openShade(id) { document.getElementById(id)?.classList.add("open"); }
function closeShade(id) { document.getElementById(id)?.classList.remove("open"); }

function showAuth() {
  ensurePasswordResetUI();
  $("#authTitle").textContent = authMode === "login" ? "Welcome back" : "Create your account";
  $("#authForm").classList.remove("hidden");
  $("#verificationForm").classList.add("hidden");
  $("#passwordResetForm")?.classList.add("hidden");
  $("#forgotPasswordBtn")?.classList.toggle("hidden", authMode !== "login");
  $("#authPasswordLabel").classList.remove("hidden");
  $("#authSubmit").textContent = authMode === "login" ? "Sign in" : "Create account";
  $("#toggleAuth").classList.remove("hidden");
  $("#resendCode").classList.add("hidden");
  $("#authMessage").textContent = "";
  openShade("authShade");
}

function showVerification(email, message) {
  pendingEmail = email;
  $("#authTitle").textContent = "Verify your email";
  $("#authForm").classList.add("hidden");
  $("#passwordResetForm")?.classList.add("hidden");
  $("#forgotPasswordBtn")?.classList.add("hidden");
  $("#verificationForm").classList.remove("hidden");
  $("#verifyEmail").value = email;
  $("#toggleAuth").classList.add("hidden");
  $("#resendCode").classList.remove("hidden");
  $("#authMessage").textContent = message || "Enter the 6-digit code sent to your email.";
}

function ensurePasswordResetUI() {
  if ($("#forgotPasswordBtn")) return;
  const forgot = document.createElement("button");
  forgot.type = "button";
  forgot.id = "forgotPasswordBtn";
  forgot.textContent = "Forgot password?";
  forgot.className = "text-button";
  forgot.style.cssText = "display:block;margin:10px 0 0 auto;text-decoration:underline;";
  $("#authForm").insertAdjacentElement("afterend", forgot);

  const panel = document.createElement("form");
  panel.id = "passwordResetForm";
  panel.className = "hidden";
  panel.style.cssText = "margin-top:14px;";
  panel.innerHTML = `
    <p class="hint">Enter your account email to receive a 6-digit password reset code.</p>
    <label for="resetEmail">Email<input id="resetEmail" type="email" autocomplete="email" required></label>
    <button type="button" id="sendResetCode" class="dark full">Send reset code</button>
    <div id="resetCodeFields" class="hidden">
      <label for="resetCode">6-digit reset code<input id="resetCode" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>
      <label for="newResetPassword">New password (at least 10 characters)<input id="newResetPassword" type="password" minlength="10" maxlength="100" autocomplete="new-password" required></label>
      <button type="submit" class="dark full">Update password</button>
    </div>
    <button type="button" id="backToSignIn" class="text-button">Back to sign in</button>`;
  $("#authForm").insertAdjacentElement("afterend", panel);

  forgot.addEventListener("click", () => {
    $("#authTitle").textContent = "Reset your password";
    $("#authForm").classList.add("hidden");
    $("#verificationForm").classList.add("hidden");
    $("#toggleAuth").classList.add("hidden");
    $("#resendCode").classList.add("hidden");
    forgot.classList.add("hidden");
    panel.classList.remove("hidden");
    $("#resetEmail").value = $("#authForm").querySelector('[name="email"]').value || "";
    $("#authMessage").textContent = "";
  });

  $("#backToSignIn").addEventListener("click", showAuth);
  $("#sendResetCode").addEventListener("click", async () => {
    const email = $("#resetEmail").value.trim().toLowerCase();
    if (!email) { $("#authMessage").textContent = "Enter your email address."; return; }
    try {
      const result = await api("/api/auth/forgot-password", {
        method: "POST", body: JSON.stringify({ email })
      });
      $("#resetCodeFields").classList.remove("hidden");
      $("#authMessage").textContent = result.message || "If your account exists, a reset code has been sent.";
    } catch (error) { $("#authMessage").textContent = error.message; }
  });

  panel.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = $("#resetEmail").value.trim().toLowerCase();
    const code = $("#resetCode").value.trim();
    const newPassword = $("#newResetPassword").value;
    try {
      const result = await api("/api/auth/reset-password", {
        method: "POST", body: JSON.stringify({ email, code, newPassword })
      });
      panel.classList.add("hidden");
      $("#authForm").classList.remove("hidden");
      $("#toggleAuth").classList.remove("hidden");
      forgot.classList.remove("hidden");
      $("#authTitle").textContent = "Welcome back";
      $("#authForm").querySelector('[name="email"]').value = email;
      $("#authForm").querySelector('[name="password"]').value = "";
      $("#authMessage").textContent = result.message || "Password updated. You can sign in now.";
    } catch (error) { $("#authMessage").textContent = error.message; }
  });
}

async function openUserDashboard() {
  if (!user) return;
  showPage("user");
  $("#userWelcome").textContent = user.email;
  $("#userAdminDashboard")?.classList.toggle("hidden", user.role !== "admin");
  $("#userCurrentDashboard")?.classList.remove("hidden");
  renderProducts();
  $("#myOrders").innerHTML = '<p class="hint">Loading your orders…</p>';
  try {
    const orders = await api("/api/orders/mine");
    $("#myOrders").innerHTML = orders.length ? orders.map((order) => `
      <div class="user-order">
        <div><b>Order #${order.id}</b> · ${money(order.total)}
          <small>${new Date(order.created_at).toLocaleString()} · ${escapeHTML(order.payment_method)}</small>
          <small>${Array.isArray(order.items) ? order.items.map((item) => `${escapeHTML(item.name)} × ${item.quantity}`).join(", ") : ""}</small>
        </div>
        <div><span class="user-status">${escapeHTML(order.order_status)}</span>
          <small>Payment: ${escapeHTML(order.payment_status)}</small></div>
      </div>`).join("") : '<p class="hint">You have no orders yet. Browse the products above and place your first order.</p>';
  } catch (error) {
    $("#myOrders").innerHTML = `<p class="hint">${escapeHTML(error.message)}</p>`;
  }
}

async function openAdmin() {
  if (!user || user.role !== "admin") return;
  try {
    const [summary, orders, allProducts] = await Promise.all([
      api("/api/admin/summary"), api("/api/admin/orders"), api("/api/admin/products")
    ]);
    showPage("admin");
    $("#metrics").innerHTML = [
      ["Products", summary.products], ["Orders", summary.orders], ["Paid revenue", money(summary.revenue)]
    ].map(([label, value]) => `<div class="metric"><small>${label}</small><strong>${value}</strong></div>`).join("");

    $("#adminOrders").innerHTML = orders.length ? orders.map((order) => `
      <div class="admin-row"><span><b>#${order.id} ${escapeHTML(order.customer_name)}</b><br>
      ${escapeHTML(order.email)} · ${money(order.total)}<br>
      <small>${escapeHTML(order.payment_method)} / ${escapeHTML(order.payment_status)} / ${escapeHTML(order.order_status)}</small></span>
      <select data-order="${order.id}">
        <option value="pending" ${order.order_status === "pending" ? "selected" : ""}>pending</option>
        <option value="processing" ${order.order_status === "processing" ? "selected" : ""}>processing</option>
        <option value="shipped" ${order.order_status === "shipped" ? "selected" : ""}>shipped</option>
        <option value="completed" ${order.order_status === "completed" ? "selected" : ""}>completed</option>
        <option value="cancelled" ${order.order_status === "cancelled" ? "selected" : ""}>cancelled</option>
      </select><button data-paid="${order.id}">Mark paid</button></div>`).join("") : "No orders yet.";

    $("#adminProducts").innerHTML = allProducts.length ? allProducts.map((product) => {
      const stockLabel = product.type === "digital" ? "Digital item" : `${Number(product.stock)} in stock`;
      const stockClass = product.type === "digital" ? "digital" : Number(product.stock) <= 3 ? "low" : "";
      return `<div class="admin-row">
        <img class="inventory-thumb" src="${escapeHTML(product.image || "https://placehold.co/120x120?text=Nara")}" alt="${escapeHTML(product.name)}">
        <span class="inventory-info"><b>${escapeHTML(product.name)}</b>
        <small>${escapeHTML(product.category)} · ${money(product.price)}</small>
        <em class="stock-pill ${stockClass}">${stockLabel}</em></span>
        ${product.active === false ? '<span class="stock-pill low">Archived</span>' : `<button data-delete="${product.id}">Archive</button>`}
      </div>`;
    }).join("") : '<p class="hint">No products yet.</p>';
  } catch (error) {
    toast(error.message);
    if (error.message.toLowerCase().includes("sign in")) showAuth();
  }
}

async function signOut() {
  try {
    await api("/api/auth/logout", { method: "POST" });
    user = null;
    $("#accountBtn").textContent = "Sign in";
    showPage("store");
    toast("Signed out");
  } catch (error) { toast(error.message); }
}

function addProductToCart(button) {
  const id = Number(button.dataset.add);
  const existing = cart.find((item) => Number(item.id) === id);
  if (existing) existing.qty += 1;
  else cart.push({ id, qty: 1 });
  saveCart();
  toast("Added to your bag");
}

$("#products").addEventListener("click", (event) => {
  const addButton = event.target.closest("[data-add]");
  if (addButton) addProductToCart(addButton);
  const tryButton = event.target.closest("[data-tryon]");
  if (tryButton) {
    const product = products.find((item) => Number(item.id) === Number(tryButton.dataset.tryon));
    if (product) openTryOn(product);
  }
});
$("#userProducts").addEventListener("click", (event) => {
  const addButton = event.target.closest("[data-add]");
  if (addButton) addProductToCart(addButton);
  const tryButton = event.target.closest("[data-tryon]");
  if (tryButton) {
    const product = products.find((item) => Number(item.id) === Number(tryButton.dataset.tryon));
    if (product) openTryOn(product);
  }
});
$("#cartLines").addEventListener("click", (event) => {
  const button = event.target.closest("[data-qty]");
  if (!button) return;
  const item = cart.find((entry) => Number(entry.id) === Number(button.dataset.qty));
  if (item) item.qty += Number(button.dataset.delta);
  cart = cart.filter((entry) => entry.qty > 0);
  saveCart();
});

$("#cartBtn").onclick = () => { renderCart(); openShade("cartShade"); };
$("#userCartBtn").onclick = () => { renderCart(); openShade("cartShade"); };
$("#accountBtn").onclick = async () => {
  if (user) { await openUserDashboard(); return; }
  authMode = "login";
  showAuth();
};
document.querySelectorAll("[data-close]").forEach((button) => {
  button.onclick = () => closeShade(button.dataset.close);
});
$("#cartShade").addEventListener("click", (event) => {
  if (event.target.id === "cartShade") closeShade("cartShade");
});
$("#authShade").addEventListener("click", (event) => {
  if (event.target.id === "authShade") closeShade("authShade");
});
$("#checkoutBtn").onclick = () => {
  if (!cart.length) return;
  $("#checkout").classList.remove("hidden");
  $("#checkout").scrollIntoView({ behavior: "smooth" });
};

$("#orderForm").onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  try {
    const result = await api("/api/orders", {
      method: "POST",
      body: JSON.stringify({
        customerName: form.get("customerName"), email: form.get("email"),
        paymentMethod: form.get("paymentMethod"),
        items: cart.map((item) => ({ productId: Number(item.id), quantity: Number(item.qty) }))
      })
    });
    cart = [];
    saveCart();
    closeShade("cartShade");
    event.target.reset();
    $("#checkout").classList.add("hidden");
    toast(`Order #${result.orderId} received · ${money(result.total)} · payment pending`);
    await loadProducts();
    if (user?.role === "customer") await openUserDashboard();
  } catch (error) { toast(error.message); }
};

$("#toggleAuth").onclick = () => {
  authMode = authMode === "login" ? "register" : "login";
  showAuth();
};
$("#authForm").onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const email = String(form.get("email")).trim().toLowerCase();
  try {
    const result = await api(`/api/auth/${authMode}`, {
      method: "POST", body: JSON.stringify({ email, password: form.get("password") })
    });
    if (authMode === "register" || result.verificationRequired) {
      showVerification(result.email || email, result.message);
      return;
    }
    user = result.user;
    closeShade("authShade");
    $("#accountBtn").textContent = "My account";
    toast("Welcome, " + user.email);
    await openUserDashboard();
  } catch (error) {
    if (error.code === "EMAIL_NOT_VERIFIED" || (authMode === "register" && error.email)) {
      showVerification(error.email || email, error.message);
      return;
    }
    $("#authMessage").textContent = error.message;
  }
};
$("#verificationForm").onsubmit = async (event) => {
  event.preventDefault();
  const code = $("#verificationCode").value.trim();
  try {
    const result = await api("/api/auth/verify-email", {
      method: "POST", body: JSON.stringify({ email: pendingEmail, code })
    });
    user = result.user;
    closeShade("authShade");
    $("#accountBtn").textContent = "My account";
    toast("Email verified. Welcome to Nara!");
    await openUserDashboard();
  } catch (error) { $("#authMessage").textContent = error.message; }
};
$("#resendCode").onclick = async () => {
  try {
    const result = await api("/api/auth/resend-verification", {
      method: "POST", body: JSON.stringify({ email: pendingEmail })
    });
    $("#authMessage").textContent = result.message || "A new code has been sent.";
  } catch (error) { $("#authMessage").textContent = error.message; }
};

$("#filters").onclick = (event) => {
  const button = event.target.closest("[data-cat]");
  if (!button) return;
  category = button.dataset.cat;
  $("#filters").querySelectorAll("button").forEach((item) => item.classList.toggle("selected", item === button));
  renderProducts();
};
$("#search").oninput = renderProducts;
$("#userBackStore").onclick = () => showPage("store");
$("#backStore").onclick = () => showPage("store");
$("#userSignOut").onclick = signOut;
$("#userAdminDashboard").onclick = () => { if (user?.role === "admin") openAdmin(); };
$("#adminUserDashboard").onclick = () => openUserDashboard();
$("#adminSignOut").onclick = signOut;
$("#refreshUserProducts").onclick = async () => {
  try { await loadProducts(); toast("Products refreshed"); }
  catch (error) { toast(error.message); }
};
$("#refreshMyOrders").onclick = openUserDashboard;

// Admin-only actions. The backend also enforces the admin role.
$("#productForm").onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const body = {
    name: form.get("name"), description: form.get("description"), category: form.get("category"),
    type: form.get("type"), price: Number(form.get("price")), image: form.get("image"),
    stock: Number(form.get("stock"))
  };
  try {
    await api("/api/admin/products", { method: "POST", body: JSON.stringify(body) });
    event.target.reset();
    toast("Product added");
    await loadProducts();
    await openAdmin();
  } catch (error) { toast(error.message); }
};
$("#adminProducts").onclick = async (event) => {
  const button = event.target.closest("[data-delete]");
  if (!button || !confirm("Archive this product?")) return;
  try {
    await api(`/api/admin/products/${button.dataset.delete}`, { method: "DELETE" });
    toast("Product archived");
    await loadProducts();
    await openAdmin();
  } catch (error) { toast(error.message); }
};
$("#adminOrders").onchange = async (event) => {
  const select = event.target.closest("[data-order]");
  if (!select) return;
  try {
    await api(`/api/admin/orders/${select.dataset.order}`, {
      method: "PATCH", body: JSON.stringify({ orderStatus: select.value, paymentStatus: "pending" })
    });
    toast("Order status updated");
  } catch (error) { toast(error.message); }
};
$("#adminOrders").onclick = async (event) => {
  const button = event.target.closest("[data-paid]");
  if (!button) return;
  const select = button.closest(".admin-row").querySelector("[data-order]");
  try {
    await api(`/api/admin/orders/${button.dataset.paid}`, {
      method: "PATCH", body: JSON.stringify({ orderStatus: select.value, paymentStatus: "paid" })
    });
    toast("Payment marked paid");
    await openAdmin();
  } catch (error) { toast(error.message); }
};

/* NARA VIRTUAL TRY-ON PROTOTYPE */
let tryonPhotoURL = null;
let tryonCurrentProduct = null;

const tryonShade = $("#tryonShade");
const tryonUserPhoto = $("#tryonUserPhoto");
const tryonProductPhoto = $("#tryonProductPhoto");

function updateTryOnOverlay() {
  const size = Number($("#tryonSize").value);
  const x = Number($("#tryonX").value);
  const y = Number($("#tryonY").value);
  const opacity = Number($("#tryonOpacity").value);
  tryonProductPhoto.style.width = size + "%";
  tryonProductPhoto.style.left = x + "%";
  tryonProductPhoto.style.top = y + "%";
  tryonProductPhoto.style.opacity = opacity / 100;
}

function openTryOn(product) {
  if (!product || !isTryOnProduct(product)) {
    toast("Virtual Try-On is available for eligible physical fashion products.");
    return;
  }
  tryonCurrentProduct = product;
  $("#tryonProductName").textContent = `${product.name} · ${money(product.price)}`;
  tryonProductPhoto.src = product.image || "https://placehold.co/500x500?text=Nara";
  tryonProductPhoto.classList.remove("hidden");

  const categoryName = String(product.category || "").toLowerCase();
  let selectedCategory = "accessories";
  if (/glass/.test(categoryName)) selectedCategory = "glasses";
  else if (/shoe|footwear/.test(categoryName)) selectedCategory = "shoes";
  else if (/watch/.test(categoryName)) selectedCategory = "watches";
  else if (/bag/.test(categoryName)) selectedCategory = "bags";
  else if (/cloth|fashion|apparel|dress|shirt|trouser|jacket/.test(categoryName)) selectedCategory = "clothing";
  $("#tryonCategory").value = selectedCategory;

  $("#tryonSize").value = 40;
  $("#tryonX").value = 50;
  $("#tryonY").value = 50;
  $("#tryonOpacity").value = 90;
  updateTryOnOverlay();

  if (tryonPhotoURL) {
    URL.revokeObjectURL(tryonPhotoURL);
    tryonPhotoURL = null;
  }
  tryonUserPhoto.removeAttribute("src");
  tryonUserPhoto.classList.add("hidden");
  $("#tryonUpload").value = "";
  $("#tryonPlaceholder").classList.remove("hidden");
  tryonShade.classList.add("open");
}

function closeTryOn() {
  tryonShade.classList.remove("open");
}

$("#tryonClose").addEventListener("click", closeTryOn);
$("#tryonDone").addEventListener("click", closeTryOn);
tryonShade.addEventListener("click", (event) => {
  if (event.target === tryonShade) closeTryOn();
});

$("#tryonUpload").addEventListener("change", (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    toast("Please select a JPG, PNG or WebP image.");
    event.target.value = "";
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    toast("Please choose an image smaller than 10 MB.");
    event.target.value = "";
    return;
  }
  if (tryonPhotoURL) URL.revokeObjectURL(tryonPhotoURL);
  tryonPhotoURL = URL.createObjectURL(file);
  tryonUserPhoto.src = tryonPhotoURL;
  tryonUserPhoto.classList.remove("hidden");
  $("#tryonPlaceholder").classList.add("hidden");
  toast("Your photo is ready for preview.");
});

["tryonSize", "tryonX", "tryonY", "tryonOpacity"].forEach((id) => {
  $("#" + id).addEventListener("input", updateTryOnOverlay);
});

$("#tryonReset").addEventListener("click", () => {
  $("#tryonSize").value = 40;
  $("#tryonX").value = 50;
  $("#tryonY").value = 50;
  $("#tryonOpacity").value = 90;
  updateTryOnOverlay();
});

$("#tryonCategory").addEventListener("change", (event) => {
  const defaults = { clothing: 55, glasses: 25, shoes: 30, watches: 20, bags: 35, accessories: 25 };
  $("#tryonSize").value = defaults[event.target.value] || 40;
  updateTryOnOverlay();
});

/* Drag the product overlay with mouse or touch */
tryonProductPhoto.addEventListener("pointerdown", (event) => {
  if (tryonProductPhoto.classList.contains("hidden")) return;
  event.preventDefault();
  tryonProductPhoto.setPointerCapture(event.pointerId);
  const preview = $("#tryonPreview");
  const bounds = preview.getBoundingClientRect();

  const move = (moveEvent) => {
    const x = ((moveEvent.clientX - bounds.left) / bounds.width) * 100;
    const y = ((moveEvent.clientY - bounds.top) / bounds.height) * 100;
    $("#tryonX").value = Math.max(0, Math.min(100, x));
    $("#tryonY").value = Math.max(0, Math.min(100, y));
    updateTryOnOverlay();
  };
  const stop = () => {
    tryonProductPhoto.removeEventListener("pointermove", move);
    tryonProductPhoto.removeEventListener("pointerup", stop);
    tryonProductPhoto.removeEventListener("pointercancel", stop);
  };
  tryonProductPhoto.addEventListener("pointermove", move);
  tryonProductPhoto.addEventListener("pointerup", stop);
  tryonProductPhoto.addEventListener("pointercancel", stop);
});

/* Download a flattened preview image */
$("#tryonDownload").addEventListener("click", async () => {
  if (!tryonUserPhoto.src || tryonUserPhoto.classList.contains("hidden")) {
    toast("Upload your photo before downloading a preview.");
    return;
  }
  if (!tryonCurrentProduct) return;

  try {
    const canvas = document.createElement("canvas");
    const width = tryonUserPhoto.naturalWidth;
    const height = tryonUserPhoto.naturalHeight;
    if (!width || !height) throw new Error("Your photo is not ready yet.");

    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");

    const scale = Math.min(width / tryonUserPhoto.clientWidth, height / tryonUserPhoto.clientHeight);
    const displayW = tryonUserPhoto.clientWidth;
    const displayH = tryonUserPhoto.clientHeight;
    const imageScale = Math.min(displayW / width, displayH / height);
    const drawnW = width * imageScale;
    const drawnH = height * imageScale;
    const offsetX = (displayW - drawnW) / 2;
    const offsetY = (displayH - drawnH) / 2;

    context.drawImage(tryonUserPhoto, 0, 0, width, height);

    const previewBounds = $("#tryonPreview").getBoundingClientRect();
    const overlayBounds = tryonProductPhoto.getBoundingClientRect();
    const leftPct = (overlayBounds.left - previewBounds.left) / previewBounds.width;
    const topPct = (overlayBounds.top - previewBounds.top) / previewBounds.height;
    const overlayWidthPct = overlayBounds.width / previewBounds.width;
    const overlayHeightPct = overlayBounds.height / previewBounds.height;

    const photoBox = {
      left: offsetX, top: offsetY, width: drawnW, height: drawnH
    };
    const x = (leftPct * displayW - photoBox.left) / imageScale;
    const y = (topPct * displayH - photoBox.top) / imageScale;
    const w = (overlayWidthPct * displayW) / imageScale;
    const h = (overlayHeightPct * displayH) / imageScale;

    const productImage = new Image();
    productImage.crossOrigin = "anonymous";
    productImage.src = tryonProductPhoto.src;
    await new Promise((resolve, reject) => {
      productImage.onload = resolve;
      productImage.onerror = () => reject(new Error("The product image cannot be exported. It may block downloads from another website."));
    });

    context.globalAlpha = Number($("#tryonOpacity").value) / 100;
    context.drawImage(productImage, x, y, w, h);
    context.globalAlpha = 1;

    const link = document.createElement("a");
    link.download = "nara-virtual-try-on.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
    toast("Preview downloaded.");
  } catch (error) {
    toast(error.message || "Unable to download this preview.");
  }
});

window.addEventListener("beforeunload", () => {
  if (tryonPhotoURL) URL.revokeObjectURL(tryonPhotoURL);
});

(async () => {
  try {
    await loadProducts();
    renderCart();
  } catch (error) {
    console.error("Nara Store product loading failed:", error);
    $("#products").innerHTML = '<p class="hint">Unable to load products. Please refresh the page.</p>';
  }
  try {
    const result = await api("/api/auth/me");
    user = result.user;
    $("#accountBtn").textContent = "My account";
    await openUserDashboard();
  } catch {
    // No signed-in session is normal for visitors.
  }
})();




