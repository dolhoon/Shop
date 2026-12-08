import { getSession, getProfile, signOut } from "./services/authService.js";
import { isSupabaseConfigured } from "./config/supabase.js";
import { supabase } from "./config/supabase.js";
import { Login } from "./pages/Login.js";
import { Dashboard } from "./pages/Dashboard.js";
import { Products } from "./pages/Products.js";
import { Categories } from "./pages/Categories.js";
import { Suppliers } from "./pages/Suppliers.js";
import { Purchases } from "./pages/Purchases.js";
import { POS } from "./pages/POS.js";
import { Reports } from "./pages/Reports.js";
import { Settings } from "./pages/Settings.js";
import { Stock } from "./pages/Stock.js";
import { Debts } from "./pages/Debts.js";
import { Usage } from "./pages/Usage.js";
import { Sidebar } from "./components/Sidebar.js";
import { Header } from "./components/Header.js";
import { notify } from "./components/Notification.js";
import { isOwner } from "./utils/permissions.js";

const app = document.querySelector("#app");

const TITLES = {
  dashboard: "Ringkasan",
  products: "Produk",
  categories: "Kategori",
  stock: "Manajemen Stok",
  purchases: "Pembelian",
  sales: "Kasir",
  suppliers: "Pemasok",
  history: "Riwayat Stok",
  reports: "Analitik & Laporan",
  settings: "Pengaturan",
  debts: "Utang & Piutang",
  usage: "Pemakaian Dapur",
};

let profile = null;
let currentRoute = "dashboard";

function placeholderPage(title) {
  const root = document.createElement("div");
  root.className = "panel";
  root.innerHTML = `
    <header class="panel__header">
      <div><span class="eyebrow">Modul operasi</span><h2>${title}</h2></div>
    </header>
    <p class="muted">Modul ini belum tersedia pada fase ini.</p>
  `;
  return root;
}

function getRoute() {
  const route = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return TITLES[route] ? route : "dashboard";
}

function renderPlaceholder(route) {
  if (route === "dashboard") return Dashboard(profile);
  if (route === "products") return Products(profile);
  if (route === "categories") return Categories(profile);
  if (route === "stock") return Stock(profile);
  if (route === "usage") return Usage(profile);
  if (route === "debts" && isOwner(profile)) return Debts();
  if (route === "sales") return POS(profile);
  if (route === "suppliers" && isOwner(profile)) return Suppliers(profile);
  if (route === "purchases" && isOwner(profile)) return Purchases(profile);
  if (route === "history") return placeholderPage("Riwayat stok");
  if (route === "reports" && isOwner(profile)) return Reports();
  if (route === "settings" && isOwner(profile)) return Settings(profile);
  return placeholderPage(TITLES[route]);
}

function renderAuthenticated() {
  currentRoute = getRoute();
  if (["reports", "settings", "suppliers", "purchases", "debts"].includes(currentRoute) && !isOwner(profile)) {
    currentRoute = "dashboard";
    window.location.hash = "#/dashboard";
  }

  app.innerHTML = `
    <div class="app-shell">
      ${Sidebar(profile)}
      <div class="main-column">
        ${Header(profile, TITLES[currentRoute])}
        <main class="main-content" id="main-content"></main>
      </div>
      <button class="sidebar-overlay" id="sidebar-overlay" type="button" aria-label="Tutup menu"></button>
    </div>
  `;

  const content = app.querySelector("#main-content");
  content.replaceChildren(renderPlaceholder(currentRoute));

  app.querySelectorAll("[data-route]").forEach((link) => {
    link.classList.toggle("active", link.dataset.route === currentRoute);
  });

  app.querySelector("#menu-button").addEventListener("click", () => {
    app.querySelector("#sidebar").classList.add("open");
    app.querySelector("#sidebar-overlay").classList.add("visible");
  });
  app.querySelector("#sidebar-overlay").addEventListener("click", closeSidebar);
  app.querySelectorAll(".nav a").forEach((link) => {
    link.addEventListener("click", closeSidebar);
  });
  app.querySelector("#logout-button").addEventListener("click", async () => {
    try {
      await signOut();
      profile = null;
      renderPublic();
    } catch (error) {
      notify(error.message || "Gagal keluar.", "error");
    }
  });
}

function closeSidebar() {
  app.querySelector("#sidebar")?.classList.remove("open");
  app.querySelector("#sidebar-overlay")?.classList.remove("visible");
}

function renderConfigurationError() {
  app.innerHTML = `
    <main class="config-page">
      <section class="config-card">
        <span class="eyebrow">Konfigurasi diperlukan</span>
        <h1>Supabase belum dikonfigurasi</h1>
        <p>Salin <code>.env.example</code> menjadi <code>.env.local</code>, lalu isi URL proyek dan publishable/anon key Supabase.</p>
        <pre><code>VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...</code></pre>
      </section>
    </main>
  `;
}

function renderPublic() {
  app.replaceChildren(
    Login(async () => {
      await initialize();
    }),
  );
}

async function initialize() {
  if (!isSupabaseConfigured) {
    renderConfigurationError();
    return;
  }

  try {
    const session = await getSession();
    if (!session) {
      renderPublic();
      return;
    }
    profile = await getProfile();
    if (!profile) {
      await signOut();
      renderPublic();
      notify("Profil pengguna tidak ditemukan.", "error");
      return;
    }
    renderAuthenticated();
  } catch (error) {
    renderPublic();
    notify(error.message || "Gagal memuat sesi.", "error");
  }
}

window.addEventListener("hashchange", () => {
  if (profile) renderAuthenticated();
});

if (supabase) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") {
      profile = null;
      renderPublic();
    }
  });
}

initialize();
