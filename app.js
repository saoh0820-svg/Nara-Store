
const $=s=>document.querySelector(s);
let products=[],cart=JSON.parse(localStorage.getItem("nara_cart")||"[]"),user=null,category="All",authMode="login",authStep="credentials",pendingEmail="";
const money=n=>"$"+Number(n).toFixed(2);
const API_BASE = "https://nara-store.onrender.com";
async function api(url,opts={}){
  const headers={...(opts.headers||{})};
  if(opts.body && !headers["Content-Type"]) headers["Content-Type"]="application/json";
  const r=await fetch(`${API_BASE}${url}`,{...opts,credentials:"include",headers});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const err=new Error(d.error||`Request failed (${r.status})`);err.code=d.code;err.email=d.email;err.verificationRequired=d.verificationRequired;throw err;}
  return d;
}
function toast(msg){const t=$("#toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),2600)}
function escapeHTML(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function loadProducts(){products=await api("/api/products");renderProducts()}
function renderProducts(){const q=$("#search").value.toLowerCase();const list=products.filter(p=>(category==="All"||p.category===category)&&(`${p.name} ${p.description} ${p.category}`).toLowerCase().includes(q));$("#products").innerHTML=list.length?list.map(p=>`<article class="product"><img src="${escapeHTML(p.image||"https://placehold.co/700x500?text=Nara")}" alt="${escapeHTML(p.name)}" onerror="this.src='https://placehold.co/700x500?text=Nara'"><div class="product-meta"><small>${escapeHTML(p.category)} · ${p.type==="digital"?"Digital":"Physical"}</small><h3>${escapeHTML(p.name)}</h3><p class="product-desc">${escapeHTML(p.description)}</p><div class="product-bottom"><span class="price">${money(p.price)}</span><button class="add" data-add="${p.id}">Add to bag +</button></div></div></article>`).join(""):'<p class="hint">No products found. Try another search.</p>'}
function saveCart(){localStorage.setItem("nara_cart",JSON.stringify(cart));renderCart()}
function renderCart(){const count=cart.reduce((n,x)=>n+x.qty,0);$("#cartCount").textContent=count;let subtotal=0;$("#cartLines").innerHTML=cart.length?cart.map(x=>{const p=products.find(p=>p.id===x.id);if(!p)return "";subtotal+=p.price*x.qty;return `<div class="cart-line"><div><b>${escapeHTML(p.name)}</b><small>${money(p.price)} each</small></div><div class="qty"><button data-qty="${p.id}" data-delta="-1">−</button>${x.qty}<button data-qty="${p.id}" data-delta="1">+</button></div></div>`}).join(""):'<p class="hint">Your bag is currently empty.</p>';$("#subtotal").textContent=money(subtotal);$("#checkoutBtn").disabled=!cart.length}
function openShade(id){$("#"+id).classList.add("open")}function closeShade(id){$("#"+id).classList.remove("open")}
$("#products").addEventListener("click",e=>{const b=e.target.closest("[data-add]");if(!b)return;const id=Number(b.dataset.add),item=cart.find(x=>x.id===id);if(item)item.qty++;else cart.push({id,qty:1});saveCart();toast("Added to your bag")});
$("#cartLines").addEventListener("click",e=>{const b=e.target.closest("[data-qty]");if(!b)return;const item=cart.find(x=>x.id===Number(b.dataset.qty));if(item)item.qty+=Number(b.dataset.delta);cart=cart.filter(x=>x.qty>0);saveCart()});
$("#cartBtn").onclick=()=>{renderCart();openShade("cartShade")};$("#accountBtn").onclick=async()=>{try{const d=await api("/api/auth/me");user=d.user;if(user.role==="admin"){await openAdmin();return}toast("Signed in as "+user.email)}catch{authMode="login";showAuth()}};
document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>closeShade(b.dataset.close));
$("#cartShade").addEventListener("click",e=>{if(e.target.id==="cartShade")closeShade("cartShade")});
$("#authShade").addEventListener("click",e=>{if(e.target.id==="authShade")closeShade("authShade")});
$("#checkoutBtn").onclick=()=>{if(!cart.length)return;$("#checkout").classList.remove("hidden");$("#checkout").scrollIntoView({behavior:"smooth"})};
$("#orderForm").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{const d=await api("/api/orders",{method:"POST",body:JSON.stringify({customerName:f.get("customerName"),email:f.get("email"),paymentMethod:f.get("paymentMethod"),items:cart.map(x=>({productId:x.id,quantity:x.qty}))})});cart=[];saveCart();closeShade("cartShade");e.target.reset();$("#checkout").classList.add("hidden");toast(`Order #${d.orderId} received · ${money(d.total)} · payment pending`);await loadProducts()}catch(err){toast(err.message)}};
function ensurePasswordResetUI(){
  if($("#forgotPasswordBtn")) return;
  const forgot=document.createElement("button");
  forgot.type="button";
  forgot.id="forgotPasswordBtn";
  forgot.textContent="Forgot password?";
  forgot.className="forgot-password-link";
  forgot.style.cssText="display:block;margin:10px 0 0 auto;padding:4px 0;border:0;background:none;color:inherit;text-decoration:underline;cursor:pointer;font:inherit;";
  $("#authForm").insertAdjacentElement("afterend",forgot);

  const panel=document.createElement("form");
  panel.id="passwordResetForm";
  panel.className="hidden";
  panel.style.cssText="margin-top:14px;";
  panel.innerHTML=`
    <p class="hint">Enter your account email to receive a 6-digit password reset code.</p>
    <label for="resetEmail">Email</label>
    <input id="resetEmail" type="email" autocomplete="email" required>
    <button type="button" id="sendResetCode" class="primary">Send reset code</button>
    <div id="resetCodeFields" class="hidden">
      <label for="resetCode">6-digit reset code</label>
      <input id="resetCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
      <label for="newResetPassword">New password (at least 10 characters)</label>
      <input id="newResetPassword" type="password" minlength="10" maxlength="100" autocomplete="new-password">
      <button type="submit" class="primary">Update password</button>
    </div>
    <button type="button" id="backToSignIn" style="margin-top:10px;">Back to sign in</button>
  `;
  $("#authForm").insertAdjacentElement("afterend",panel);
  forgot.addEventListener("click",()=>{
    authMode="login";
    $("#authTitle").textContent="Reset your password";
    $("#authForm").classList.add("hidden");
    $("#verificationForm").classList.add("hidden");
    $("#toggleAuth").classList.add("hidden");
    $("#resendCode").classList.add("hidden");
    forgot.classList.add("hidden");
    panel.classList.remove("hidden");
    $("#resetEmail").value=$("#authForm").querySelector('[name="email"]')?.value||"";
    $("#authMessage").textContent="";
  });
  $("#backToSignIn").addEventListener("click",showAuth);
  $("#sendResetCode").addEventListener("click",async()=>{
    const email=$("#resetEmail").value.trim().toLowerCase();
    if(!email){$("#authMessage").textContent="Enter your email address.";return;}
    try{
      const d=await api("/api/auth/forgot-password",{method:"POST",body:JSON.stringify({email})});
      $("#resetCodeFields").classList.remove("hidden");
      $("#authMessage").textContent=d.message||"If your account exists, a reset code has been sent.";
    }catch(err){$("#authMessage").textContent=err.message;}
  });
  panel.addEventListener("submit",async e=>{
    e.preventDefault();
    const email=$("#resetEmail").value.trim().toLowerCase();
    const code=$("#resetCode").value.trim();
    const newPassword=$("#newResetPassword").value;
    try{
      const d=await api("/api/auth/reset-password",{method:"POST",body:JSON.stringify({email,code,newPassword})});
      $("#authMessage").textContent=d.message||"Password updated. You can sign in now.";
      panel.classList.add("hidden");
      $("#authForm").classList.remove("hidden");
      $("#toggleAuth").classList.remove("hidden");
      forgot.classList.remove("hidden");
      $("#authTitle").textContent="Welcome back";
      $("#authForm").querySelector('[name="email"]').value=email;
      $("#authForm").querySelector('[name="password"]').value="";
    }catch(err){$("#authMessage").textContent=err.message;}
  });
}

function showAuth(){
  ensurePasswordResetUI();
  authStep="credentials";
  $("#authTitle").textContent=authMode==="login"?"Welcome back":"Create your account";
  $("#authForm").classList.remove("hidden");
  $("#verificationForm").classList.add("hidden");
  $("#passwordResetForm")?.classList.add("hidden");
  $("#forgotPasswordBtn")?.classList.toggle("hidden",authMode!=="login");
  $("#authPasswordLabel").classList.remove("hidden");
  $("#authSubmit").textContent=authMode==="login"?"Sign in":"Create account";
  $("#toggleAuth").classList.remove("hidden");
  $("#resendCode").classList.add("hidden");
  $("#authMessage").textContent="";
  openShade("authShade");
}
function showVerification(email,message){
  authStep="verify";pendingEmail=email;
  $("#authTitle").textContent="Verify your email";
  $("#authForm").classList.add("hidden");
  $("#verificationForm").classList.remove("hidden");
  $("#verifyEmail").value=email;
  $("#toggleAuth").classList.add("hidden");
  $("#resendCode").classList.remove("hidden");
  $("#authMessage").textContent=message||"Enter the 6-digit code sent to your email. The code expires in 10 minutes.";
}
$("#toggleAuth").onclick=()=>{authMode=authMode==="login"?"register":"login";showAuth()};
$("#authForm").onsubmit=async e=>{
  e.preventDefault();const f=new FormData(e.target);const email=String(f.get("email")).trim().toLowerCase();
  try{
    const d=await api("/api/auth/"+authMode,{method:"POST",body:JSON.stringify({email,password:f.get("password")})});
    if(authMode==="register"||d.verificationRequired){showVerification(d.email||email,d.message||"Check your email for your verification code.");return;}
    user=d.user;closeShade("authShade");toast("Welcome, "+user.email);$("#accountBtn").textContent=user.role==="admin"?"Dashboard":"Account";if(user.role==="admin")openAdmin();
  }catch(err){
    if(err.code==="EMAIL_NOT_VERIFIED" || (authMode==="register" && err.email)){showVerification(err.email||email,err.message);return;}
    $("#authMessage").textContent=err.message;
  }
};
$("#verificationForm").onsubmit=async e=>{
  e.preventDefault();const code=$("#verificationCode").value.trim();
  try{const d=await api("/api/auth/verify-email",{method:"POST",body:JSON.stringify({email:pendingEmail,code})});user=d.user;closeShade("authShade");$("#accountBtn").textContent=user.role==="admin"?"Dashboard":"Account";toast("Email verified. Welcome to Nara!");if(user.role==="admin")openAdmin();}
  catch(err){$("#authMessage").textContent=err.message;}
};
$("#resendCode").onclick=async()=>{try{const d=await api("/api/auth/resend-verification",{method:"POST",body:JSON.stringify({email:pendingEmail})});$("#authMessage").textContent=d.message||"A new code has been sent.";}catch(err){$("#authMessage").textContent=err.message;}};
$("#filters").onclick=e=>{const b=e.target.closest("[data-cat]");if(!b)return;category=b.dataset.cat;$("#filters").querySelectorAll("button").forEach(x=>x.classList.toggle("selected",x===b));renderProducts()};
$("#search").oninput=renderProducts;
async function openAdmin(){try{const [summary,orders,allProducts]=await Promise.all([api("/api/admin/summary"),api("/api/admin/orders"),api("/api/products")]);$("#adminPage").classList.remove("hidden");$("#metrics").innerHTML=[["Products",summary.products],["Orders",summary.orders],["Paid revenue",money(summary.revenue)]].map(x=>`<div class="metric"><small>${x[0]}</small><strong>${x[1]}</strong></div>`).join("");$("#adminOrders").innerHTML=orders.length?orders.map(o=>`<div class="admin-row"><span><b>#${o.id} ${escapeHTML(o.customer_name)}</b><br>${escapeHTML(o.email)} · ${money(o.total)}<br><small>${escapeHTML(o.payment_method)} / ${o.payment_status} / ${o.order_status}</small></span><select data-order="${o.id}"><option ${o.order_status==="pending"?"selected":""}>pending</option><option ${o.order_status==="processing"?"selected":""}>processing</option><option ${o.order_status==="shipped"?"selected":""}>shipped</option><option ${o.order_status==="completed"?"selected":""}>completed</option><option ${o.order_status==="cancelled"?"selected":""}>cancelled</option></select><button data-paid="${o.id}">Mark paid</button></div>`).join(""):"No orders yet.";$("#adminProducts").innerHTML=allProducts.length?allProducts.map(p=>{const stockLabel=p.type==="digital"?"Digital item":`${Number(p.stock)} in stock`;const stockClass=p.type==="digital"?"digital":Number(p.stock)<=3?"low":"";return `<div class="admin-row"><img class="inventory-thumb" src="${escapeHTML(p.image||"https://placehold.co/120x120?text=Nara")}" alt="${escapeHTML(p.name)}" onerror="this.src='https://placehold.co/120x120?text=Nara'"><span class="inventory-info"><b>${escapeHTML(p.name)}</b><small>${escapeHTML(p.category)} · ${money(p.price)}</small><em class="stock-pill ${stockClass}">${stockLabel}</em></span><button data-delete="${p.id}" title="Archive product">Archive</button></div>`}).join(""):'<p class="hint">No products yet. Add your first product using the form.</p>' }catch(e){toast(e.message);if(e.message.includes("Sign in"))showAuth()}}
$("#accountBtn").addEventListener("contextmenu",async e=>{e.preventDefault();try{await api("/api/auth/logout",{method:"POST"});user=null;$("#accountBtn").textContent="Sign in";toast("Signed out")}catch(err){toast(err.message)}});
$("#backStore").onclick=()=>$("#adminPage").classList.add("hidden");
$("#productForm").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);const body={name:f.get("name"),description:f.get("description"),category:f.get("category"),type:f.get("type"),price:Number(f.get("price")),image:f.get("image"),stock:Number(f.get("stock"))};try{await api("/api/admin/products",{method:"POST",body:JSON.stringify(body)});e.target.reset();toast("Product added");await loadProducts();await openAdmin()}catch(err){toast(err.message)}};
$("#adminProducts").onclick=async e=>{const b=e.target.closest("[data-delete]");if(!b)return;if(!confirm("Archive this product?"))return;try{await api("/api/admin/products/"+b.dataset.delete,{method:"DELETE"});toast("Product archived");await loadProducts();await openAdmin()}catch(err){toast(err.message)}};
$("#adminOrders").onchange=async e=>{const s=e.target.closest("[data-order]");if(!s)return;try{await api("/api/admin/orders/"+s.dataset.order,{method:"PATCH",body:JSON.stringify({orderStatus:s.value,paymentStatus:"pending"})});toast("Order status updated")}catch(err){toast(err.message)}};
$("#adminOrders").onclick=async e=>{const b=e.target.closest("[data-paid]");if(!b)return;const row=b.closest(".admin-row"),sel=row.querySelector("[data-order]");try{await api("/api/admin/orders/"+b.dataset.paid,{method:"PATCH",body:JSON.stringify({orderStatus:sel.value,paymentStatus:"paid"})});toast("Payment marked paid");await openAdmin()}catch(err){toast(err.message)}};
(async()=>{try{await loadProducts();renderCart();const d=await api("/api/auth/me");user=d.user;$("#accountBtn").textContent=user.role==="admin"?"Dashboard":"Account"}catch(e){console.warn(e)}})();





