import {
  getOwnerDashboard,
  getOwnerInventoryReport,
  getStaffOperationalDashboard,
} from "../services/reportService.js";
import { compareDecimal } from "../utils/decimal.js";
import { formatRupiah } from "../utils/currency.js";
import { formatNumberId, formatPercent, formatQuantity } from "../utils/numberFormat.js";
import { formatJakartaDate } from "../utils/reportDate.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { isOwner } from "../utils/permissions.js";
import { getOperationalPreferences } from "../services/settingsService.js";
import { notify } from "../components/Notification.js";
import { batchLabelTitle, getBatchLabels } from "../utils/batchLabel.js";
import { getOwnerPhase9Dashboard } from "../services/debtService.js";
import { getJakartaDate } from "../utils/reportDate.js";

function count(value) {
  return formatNumberId(value);
}

function formatDashboardMoney(value) {
  return formatRupiah(value, { maximumFractionDigits: 0 });
}

function trendChart(trend) {
  const width = 760;
  const height = 240;
  const left = 44;
  const right = 12;
  const top = 14;
  const bottom = 38;
  const points = trend.map((row) => {
    const value = Number(row.revenue);
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  });
  const maximum = Math.max(1, ...points);
  const chartWidth = width - left - right;
  const chartHeight = height - top - bottom;
  const coordinates = points.map((value, index) => {
    const x = left + (points.length <= 1 ? chartWidth / 2 : (index * chartWidth) / (points.length - 1));
    const y = top + chartHeight - (value / maximum) * chartHeight;
    return { x, y };
  });
  const line = coordinates.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
  const gridLines = [0, 0.5, 1].map((ratio) => {
    const y = top + chartHeight * ratio;
    return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" class="analytics-chart__grid" />`;
  }).join("");
  const dots = coordinates.map((point, index) => `
    <circle cx="${point.x}" cy="${point.y}" r="3.5" class="analytics-chart__dot">
      <title>${escapeHtml(formatJakartaDate(trend[index].date))}: ${escapeHtml(formatDashboardMoney(trend[index].revenue))}</title>
    </circle>
  `).join("");
  const labels = trend.map((row, index) => {
    if (index % 2 !== 0 && index !== trend.length - 1) return "";
    return `<text x="${coordinates[index].x}" y="${height - 10}" text-anchor="middle" class="analytics-chart__label">${escapeHtml(row.date.slice(5))}</text>`;
  }).join("");
  return `<svg class="analytics-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Grafik omzet harian 14 hari terakhir">
    ${gridLines}
    <polyline points="${line}" class="analytics-chart__line" />
    ${dots}${labels}
  </svg>`;
}

function comparisonText(percent) {
  if (percent === null || percent === undefined) return "Belum ada data pembanding";
  const sign = compareDecimal(String(percent), "0", 2) > 0 ? "+" : "";
  return `${sign}${formatPercent(percent)} dibanding periode sebelumnya`;
}

function lowStockTable(items, enabled = true) {
  if (!enabled) return '<p class="muted analytics-empty">Peringatan stok rendah dinonaktifkan di pengaturan.</p>';
  if (!items.length) return '<p class="muted analytics-empty">Tidak ada produk dengan stok menipis.</p>';
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Produk</th><th>Stok</th><th>Batas minimum</th></tr></thead><tbody>
    ${items.map((item) => `<tr><td>${escapeHtml(item.name)}</td><td>${formatQuantity(item.stock)} ${escapeHtml(item.unit)}</td><td>${formatQuantity(item.minimum_stock)} ${escapeHtml(item.unit)}</td></tr>`).join("")}
  </tbody></table></div>`;
}

function expirationTable(items, enabled = true) {
  if (!enabled) return '<p class="muted analytics-empty">Peringatan kedaluwarsa dinonaktifkan di pengaturan.</p>';
  if (!items.length) return '<p class="muted analytics-empty">Tidak ada batch kedaluwarsa atau mendekati tanggal kedaluwarsa.</p>';
  const batchLabels = getBatchLabels(items);
  return `<div class="table-wrap expiration-table-wrap"><table class="data-table expiration-table"><thead><tr><th>Produk / batch</th><th>Jumlah</th><th>Kedaluwarsa</th><th>Status</th></tr></thead><tbody>
    ${items.map((item, index) => `<tr>
      <td data-label="Produk / batch"><strong class="expiration-product-name">${escapeHtml(item.product_name)}</strong><small class="table-subtext expiration-batch" title="${escapeHtml(batchLabelTitle(item.batch_number))}">${escapeHtml(batchLabels[index])}</small></td>
      <td data-label="Jumlah">${formatQuantity(item.quantity)} ${escapeHtml(item.unit)}</td>
      <td data-label="Kedaluwarsa">${escapeHtml(formatJakartaDate(item.expiration_date))}</td>
      <td data-label="Status"><span class="badge ${item.status === "expired" ? "badge--danger" : ""}">${item.status === "expired" ? "Lewat tanggal" : "Segera"}</span></td>
    </tr>`).join("")}
  </tbody></table></div>`;
}

function ownerMarkup() {
  return `
    <section class="analytics-page">
      <div class="analytics-heading">
        <div><span class="eyebrow">Ringkasan usaha</span><h2>Performa toko</h2><p class="muted" id="dashboard-as-of">Memuat periode...</p></div>
        <a class="secondary-button analytics-link" href="#/reports">Buka laporan</a>
      </div>
      <div class="metric-grid analytics-periods" id="dashboard-periods">
        <p class="panel table-message" role="status">Memuat ringkasan penjualan...</p>
      </div>
      <p class="analytics-note">Laba kotor dihitung dari penjualan setelah diskon dikurangi HPP snapshot barang terjual. Belum dikurangi biaya operasional dan bukan laba bersih.</p>
      <section class="panel analytics-panel">
        <header class="panel__header"><div><span class="eyebrow">14 hari terakhir</span><h2>Tren omzet</h2></div></header>
        <div id="dashboard-trend" class="analytics-chart-wrap"><p class="muted">Memuat grafik...</p></div>
      </section>
      <section class="metric-grid analytics-inventory" id="dashboard-inventory">
        <p class="panel table-message" role="status">Memuat kondisi stok...</p>
      </section>
      <section class="metric-grid analytics-inventory" id="dashboard-phase9">
        <p class="panel table-message" role="status">Memuat saldo utang, piutang, dan pemakaian...</p>
      </section>
      <div class="analytics-two-column">
        <section class="panel analytics-panel">
          <header class="panel__header"><div><span class="eyebrow">Perlu diperiksa</span><h2>Stok menipis</h2></div></header>
          <div id="dashboard-low-stock"><p class="muted">Memuat data...</p></div>
        </section>
        <section class="panel analytics-panel">
          <header class="panel__header"><div><span class="eyebrow">Pemantauan batch</span><h2>Kedaluwarsa</h2></div></header>
          <div id="dashboard-expiration"><p class="muted">Memuat data...</p></div>
        </section>
      </div>
    </section>
  `;
}

function staffMarkup() {
  return `
    <section class="analytics-page">
      <div class="analytics-heading">
        <div><span class="eyebrow">Operasional</span><h2>Kondisi toko</h2><p class="muted" id="dashboard-as-of">Memuat data...</p></div>
      </div>
      <div class="metric-grid analytics-inventory" id="dashboard-staff-metrics">
        <p class="panel table-message" role="status">Memuat kondisi stok...</p>
      </div>
      <div class="analytics-two-column">
        <section class="panel analytics-panel"><header class="panel__header"><div><span class="eyebrow">Perlu diperiksa</span><h2>Stok menipis</h2></div></header><div id="dashboard-low-stock"><p class="muted">Memuat data...</p></div></section>
        <section class="panel analytics-panel"><header class="panel__header"><div><span class="eyebrow">Pemantauan batch</span><h2>Kedaluwarsa</h2></div></header><div id="dashboard-expiration"><p class="muted">Memuat data...</p></div></section>
      </div>
    </section>
  `;
}

export function Dashboard(profile) {
  const owner = isOwner(profile);
  const root = document.createElement("div");
  root.className = "dashboard-page";
  root.innerHTML = owner ? ownerMarkup() : staffMarkup();

  function showError(error) {
    root.innerHTML = `<section class="panel analytics-error" role="alert">
      <h2>Ringkasan belum bisa dimuat</h2>
      <p>${escapeHtml(error.message || "Terjadi kesalahan saat mengambil data.")}</p>
      <button class="secondary-button" id="dashboard-retry" type="button">Coba lagi</button>
    </section>`;
    root.querySelector("#dashboard-retry").addEventListener("click", load);
  }

  async function loadOperationalPreferences() {
    try {
      return await getOperationalPreferences();
    } catch (error) {
      notify(
        `Pengaturan operasional gagal dimuat; ringkasan tetap tersedia dengan peringatan aktif. ${error.message || ""}`.trim(),
        "error",
      );
      return {
        low_stock_alert_enabled: true,
        expiration_alert_enabled: true,
      };
    }
  }

  async function load() {
    try {
      if (!owner) {
        const [data, preferences] = await Promise.all([
          getStaffOperationalDashboard(),
          loadOperationalPreferences(),
        ]);
        root.querySelector("#dashboard-as-of").textContent = `Data per ${formatJakartaDate(data.as_of)} (Asia/Jakarta)`;
        root.querySelector("#dashboard-staff-metrics").innerHTML = `
          <article class="metric-card"><span>Produk aktif</span><strong>${count(data.active_products)}</strong></article>
          <article class="metric-card metric-card--alert"><span>Stok menipis</span><strong>${preferences.low_stock_alert_enabled ? count(data.low_stock_count) : "Nonaktif"}</strong></article>
          <article class="metric-card metric-card--alert"><span>Stok habis</span><strong>${count(data.out_of_stock_count)}</strong></article>
          <article class="metric-card"><span>Stok tidak cocok dengan riwayat</span><strong>${count(data.stock_movement_mismatch_count)}</strong></article>
          <article class="metric-card metric-card--alert"><span>Batch kedaluwarsa</span><strong>${preferences.expiration_alert_enabled ? count(data.expired_batch_count) : "Nonaktif"}</strong></article>
          <article class="metric-card"><span>Batch segera kedaluwarsa</span><strong>${preferences.expiration_alert_enabled ? count(data.expiring_batch_count) : "Nonaktif"}</strong></article>
        `;
        root.querySelector("#dashboard-low-stock").innerHTML = lowStockTable(data.low_stock || [], preferences.low_stock_alert_enabled);
        root.querySelector("#dashboard-expiration").innerHTML = expirationTable(data.expiration_alerts || [], preferences.expiration_alert_enabled);
        return;
      }

      const [data, inventory, preferences] = await Promise.all([
        getOwnerDashboard(),
        getOwnerInventoryReport(1, 10),
        loadOperationalPreferences(),
      ]);
      const periods = data.periods;
      root.querySelector("#dashboard-as-of").textContent = `Data per ${formatJakartaDate(data.as_of)} (Asia/Jakarta)`;
      root.querySelector("#dashboard-periods").innerHTML = ["today", "week", "month"].map((key) => {
        const period = periods[key];
        const label = { today: "Hari ini", week: "Minggu ini", month: "Bulan ini" }[key];
        return `<article class="metric-card analytics-finance-card">
          <span>Omzet ${label.toLocaleLowerCase("id-ID")}</span>
          <strong class="metric-card__amount">${formatDashboardMoney(period.revenue)}</strong>
          <small>${count(period.transaction_count)} transaksi · rata-rata ${formatDashboardMoney(period.average_transaction)}</small>
          <small class="analytics-comparison">${comparisonText(period.revenue_change_percent)}</small>
          <small>Laba kotor ${formatDashboardMoney(period.gross_profit)}</small>
        </article>`;
      }).join("");
      root.querySelector("#dashboard-trend").innerHTML = trendChart(data.trend || []);

      const stock = inventory.summary;
      root.querySelector("#dashboard-inventory").innerHTML = `
        <article class="metric-card"><span>Produk aktif</span><strong>${count(stock.active_products)}</strong></article>
        <article class="metric-card metric-card--alert"><span>Stok menipis</span><strong>${preferences.low_stock_alert_enabled ? count(stock.low_stock_count) : "Nonaktif"}</strong></article>
        <article class="metric-card metric-card--alert"><span>Stok habis</span><strong>${count(stock.out_of_stock_count)}</strong></article>
        <article class="metric-card"><span>Nilai persediaan</span><strong class="metric-card__amount">${formatDashboardMoney(stock.stock_value)}</strong><small>Berdasarkan nilai batch aktif</small></article>
      `;
      const mismatch = Number(stock.inconsistent_product_count || 0);
      const movementMismatch = Number(stock.movement_mismatch_count || 0);
      if (mismatch > 0 || movementMismatch > 0) {
        const warnings = [];
        if (mismatch > 0) warnings.push(`${count(mismatch)} produk memiliki stok batch yang tidak cocok; nilainya tidak masuk valuasi.`);
        if (movementMismatch > 0) warnings.push(`${count(movementMismatch)} produk tidak cocok dengan total pergerakan stok.`);
        root.querySelector("#dashboard-inventory").insertAdjacentHTML("afterend", `<p class="analytics-warning" role="status">${warnings.join(" ")}</p>`);
      }
      root.querySelector("#dashboard-low-stock").innerHTML = lowStockTable(
        inventory.low_stock || [],
        preferences.low_stock_alert_enabled,
      );
      root.querySelector("#dashboard-expiration").innerHTML = expirationTable(
        inventory.expiration_summary?.alerts || [],
        preferences.expiration_alert_enabled,
      );
      try {
        const asOf = getJakartaDate();
        const summary = await getOwnerPhase9Dashboard(`${asOf.slice(0, 7)}-01`, asOf);
        root.querySelector("#dashboard-phase9").innerHTML = `
          <article class="metric-card"><span>Sisa utang toko</span><strong class="metric-card__amount">${formatDashboardMoney(summary.payable_balance)}</strong></article>
          <article class="metric-card"><span>Piutang belum diterima</span><strong class="metric-card__amount">${formatDashboardMoney(summary.receivable_balance)}</strong></article>
          <article class="metric-card"><span>Pembayaran utang bulan ini</span><strong class="metric-card__amount">${formatDashboardMoney(summary.payable_paid_period)}</strong></article>
          <article class="metric-card"><span>Penerimaan piutang bulan ini</span><strong class="metric-card__amount">${formatDashboardMoney(summary.receivable_collected_period)}</strong></article>
          <article class="metric-card"><span>Catatan belum lunas</span><strong>${count(summary.open_debt_count)}</strong></article>
          <article class="metric-card"><span>Kredit lama perlu dicocokkan</span><strong>${count(summary.unreconciled_legacy_credit_sales_count)}</strong><small>Nilai transaksi ${formatDashboardMoney(summary.unreconciled_legacy_credit_sales_value)}; bukan saldo terverifikasi.</small></article>
          <article class="metric-card"><span>Nilai barang dipakai bulan ini</span><strong class="metric-card__amount">${formatDashboardMoney(summary.internal_usage_value_period)}</strong></article>
          <a class="secondary-button analytics-link" href="#/debts">Buka utang & piutang</a>
        `;
      } catch (phaseError) {
        root.querySelector("#dashboard-phase9").innerHTML = `
          <article class="metric-card"><span>Utang, piutang, dan pemakaian</span><strong>Belum tersedia</strong>
            <small>Jalankan migration 012 dan 013 di Supabase untuk mengaktifkan ringkasan ini.</small></article>
        `;
      }
    } catch (error) {
      showError(error);
    }
  }

  load();
  return root;
}
