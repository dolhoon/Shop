import {
  getAllInventoryReport,
  getAllProductAnalytics,
  getAllSalesReport,
  getOwnerInventoryReport,
  getOwnerProductAnalytics,
  getOwnerSalesReport,
} from "../services/reportService.js";
import { formatRupiahExact } from "../utils/currency.js";
import { formatNumberId, formatPercent, formatQuantity } from "../utils/numberFormat.js";
import { toExcelNumber } from "../utils/excel.js";
import { formatJakartaDate, formatJakartaDateTime, getJakartaDate } from "../utils/reportDate.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { batchLabelTitle, getBatchLabels } from "../utils/batchLabel.js";
import { getOwnerPhase9Report } from "../services/debtService.js";

const PAYMENT_LABELS = { cash: "Tunai", transfer: "Transfer", qris: "QRIS", credit: "Kredit" };
const SALES_PAGE_SIZE = 50;
const REPORT_PAGE_SIZE = 100;
const EXCEL_QUANTITY_FORMAT = "#,##0.######";
const EXCEL_CURRENCY_FORMAT = '"Rp" #,##0.##########;[Red]-"Rp" #,##0.##########';
const EXCEL_PERCENT_FORMAT = '0.##"%"';

function count(value) {
  return formatNumberId(value);
}

function paymentLabel(value) {
  return PAYMENT_LABELS[value] || value || "-";
}

function amount(value) {
  return formatRupiahExact(value);
}

function quantity(value, unit = "") {
  return `${formatQuantity(value ?? "0")}${unit ? ` ${escapeHtml(unit)}` : ""}`;
}

function createTable(headers, rows, emptyMessage, tableClass = "") {
  if (!rows.length) return `<p class="muted analytics-empty">${emptyMessage}</p>`;
  return `<div class="table-wrap"><table class="data-table ${tableClass}"><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

async function writeWorkbook(fileName, sheetName, headers, rows, numberFormats = {}) {
  const XLSX = await import("xlsx");
  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  worksheet["!cols"] = headers.map((header) => ({ wch: Math.min(34, Math.max(14, header.length + 2)) }));
  worksheet["!autofilter"] = { ref: `A1:${XLSX.utils.encode_col(headers.length - 1)}${Math.max(1, rows.length + 1)}` };
  for (let row = 2; row <= rows.length + 1; row += 1) {
    Object.entries(numberFormats).forEach(([columnIndex, numberFormat]) => {
      const column = Number(columnIndex);
      const cell = worksheet[XLSX.utils.encode_cell({ r: row - 1, c: column })];
      if (cell && typeof cell.v === "number") {
        cell.z = numberFormat;
      }
    });
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  XLSX.writeFile(workbook, fileName);
}

function detailMarkup(sale) {
  const lines = (sale.items || []).map((item) => `<tr>
    <td>${escapeHtml(item.product_name)}</td>
    <td>${quantity(item.quantity, item.unit_name)}</td>
    <td>${amount(item.unit_price)}</td>
    <td>${amount(item.subtotal)}</td>
    <td>${amount(item.discount_amount)}</td>
    <td>${amount(item.total)}</td>
    <td>${amount(item.gross_profit)}</td>
  </tr>`);
  return `<section class="panel report-detail" aria-live="polite">
    <header class="panel__header"><div><span class="eyebrow">Detail transaksi</span><h2>${escapeHtml(sale.reference_number || sale.sale_id)}</h2></div>
      <button class="text-button" type="button" id="close-sale-detail">Tutup</button>
    </header>
    <p class="muted">${escapeHtml(formatJakartaDateTime(sale.created_at))} · ${escapeHtml(paymentLabel(sale.payment_method))}</p>
    ${createTable(["Produk", "Jumlah / satuan", "Harga satuan", "Subtotal", "Diskon", "Omzet bersih", "Laba kotor"], lines, "Transaksi tidak memiliki detail item.")}
    <div class="report-detail__totals">
      <span>Subtotal ${amount(sale.subtotal_amount)}</span>
      <span>Diskon ${amount(sale.discount_amount)}</span>
      <strong>Omzet ${amount(sale.total_amount)}</strong>
      <strong>Laba kotor ${amount(sale.gross_profit)}</strong>
    </div>
  </section>`;
}

export function Reports() {
  const today = getJakartaDate();
  const root = document.createElement("section");
  root.className = "reports-page analytics-page";
  root.innerHTML = `
    <div class="analytics-heading">
      <div><span class="eyebrow">Data usaha</span><h2>Analitik & laporan</h2><p class="muted">Omzet sudah memperhitungkan diskon. Laba kotor belum dikurangi biaya operasional.</p></div>
    </div>
    <section class="panel report-filters">
      <label><span>Dari tanggal</span><input id="report-from" type="date" value="${today.slice(0, 7)}-01" /></label>
      <label><span>Sampai tanggal</span><input id="report-to" type="date" value="${today}" /></label>
      <label><span>Metode pembayaran</span><select id="report-payment">
        <option value="all">Semua metode</option><option value="cash">Tunai</option><option value="transfer">Transfer</option><option value="qris">QRIS</option><option value="credit">Kredit</option>
      </select></label>
      <label class="report-search"><span>Nomor transaksi</span><input id="report-search" type="search" placeholder="Cari nomor transaksi..." /></label>
      <button class="primary-button" id="report-apply" type="button">Terapkan</button>
    </section>
    <p class="form-error report-error" id="report-error" role="alert"></p>
    <p class="report-status" id="report-status" aria-live="polite"></p>

    <section class="panel analytics-panel">
      <header class="panel__header report-section-heading">
        <div><span class="eyebrow">Transaksi</span><h2>Laporan penjualan</h2></div>
        <button class="secondary-button" id="export-sales" type="button">Export penjualan Excel</button>
      </header>
      <div class="metric-grid report-summary" id="sales-summary"><p class="muted">Memuat laporan...</p></div>
      <div id="sales-table"><p class="muted">Memuat transaksi...</p></div>
      <div class="pagination report-pagination" id="sales-pagination"></div>
      <div id="sale-detail"></div>
    </section>

    <section class="panel analytics-panel">
      <header class="panel__header report-section-heading">
        <div><span class="eyebrow">Kinerja produk</span><h2>Analisis produk</h2></div>
        <button class="secondary-button" id="export-products" type="button">Export produk terlaris Excel</button>
      </header>
      <div class="analytics-ranking-grid" id="product-rankings"><p class="muted">Memuat analisis produk...</p></div>
      <div class="report-table-heading"><h3>Rincian produk dalam rentang tanggal</h3></div>
      <div id="product-table"><p class="muted">Memuat produk...</p></div>
      <div class="pagination report-pagination" id="product-pagination"></div>
      <div class="report-export-row"><button class="secondary-button" id="export-gross-profit" type="button">Export laba kotor Excel</button></div>
    </section>

    <section class="panel analytics-panel">
      <header class="panel__header report-section-heading">
        <div><span class="eyebrow">Persediaan aktif</span><h2>Monitoring stok</h2></div>
        <button class="secondary-button" id="export-inventory" type="button">Export stok Excel</button>
      </header>
      <div class="metric-grid report-summary" id="inventory-summary"><p class="muted">Memuat stok...</p></div>
      <p class="analytics-warning" id="inventory-warning" hidden></p>
      <div id="inventory-table"><p class="muted">Memuat stok...</p></div>
      <div class="pagination report-pagination" id="inventory-pagination"></div>
      <div class="report-expiration"><h3>Batch kedaluwarsa / mendekati tanggal kedaluwarsa</h3><div id="expiration-table"><p class="muted">Memuat batch...</p></div></div>
      <p class="muted">Stok berlebih tidak dihitung karena produk belum memiliki batas stok maksimum.</p>
    </section>
    <section class="panel analytics-panel">
      <header class="panel__header"><div><span class="eyebrow">Arus uang & pemakaian sendiri</span><h2>Ringkasan tambahan</h2></div></header>
      <p class="muted">Pembayaran utang/piutang ditampilkan terpisah dari omzet dan pembelian agar tidak dihitung dua kali. Catatan pribadi tidak dimasukkan.</p>
      <div id="phase9-report"><p class="muted">Memuat ringkasan...</p></div>
    </section>
    <p class="analytics-note">HPP dan laba kotor menggunakan snapshot biaya pada detail penjualan. Pastikan kualitas data historis pada database sebelum menjadikan laporan sebagai dasar keputusan keuangan.</p>
  `;

  const state = {
    sales: null,
    products: null,
    inventory: null,
    selectedSaleId: null,
    appliedFilters: null,
    loading: false,
    exporting: false,
  };

  function filters() {
    return {
      from: root.querySelector("#report-from").value,
      to: root.querySelector("#report-to").value,
      paymentMethod: root.querySelector("#report-payment").value,
      search: root.querySelector("#report-search").value.trim(),
    };
  }

  function setStatus(message) {
    root.querySelector("#report-status").textContent = message;
  }

  function setError(message) {
    root.querySelector("#report-error").textContent = message;
  }

  function validateDates({ from, to }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
      throw new Error("Pilih rentang tanggal yang valid.");
    }
  }

  function renderSales() {
    if (!state.sales) return;
    const report = state.sales;
    const summary = report.summary;
    root.querySelector("#sales-summary").innerHTML = `
      <article class="metric-card"><span>Omzet setelah diskon</span><strong>${amount(summary.revenue)}</strong><small>Diskon ${amount(summary.discount_amount)}</small></article>
      <article class="metric-card"><span>Transaksi</span><strong>${count(summary.transaction_count)}</strong><small>Rata-rata ${amount(summary.average_transaction)}</small></article>
      <article class="metric-card"><span>Laba kotor</span><strong>${amount(summary.gross_profit)}</strong><small>Berdasarkan HPP snapshot</small></article>
    `;
    const rows = (report.rows || []).map((sale) => `<tr>
      <td>${escapeHtml(formatJakartaDateTime(sale.created_at))}</td>
      <td><strong>${escapeHtml(sale.reference_number || sale.sale_id)}</strong></td>
      <td>${escapeHtml(paymentLabel(sale.payment_method))}</td>
      <td>${count(sale.item_count)}</td>
      <td>${amount(sale.discount_amount)}</td>
      <td><strong>${amount(sale.total_amount)}</strong></td>
      <td>${amount(sale.gross_profit)}</td>
      <td><button class="text-button" type="button" data-open-sale="${escapeHtml(sale.sale_id)}">Detail</button></td>
    </tr>`);
    root.querySelector("#sales-table").innerHTML = createTable(
      ["Tanggal", "No. transaksi", "Pembayaran", "Baris item", "Diskon", "Omzet", "Laba kotor", ""],
      rows,
      "Tidak ada transaksi pada filter ini.",
    );
    renderPagination("sales-pagination", report, "sales");
    const selected = (report.rows || []).find((sale) => sale.sale_id === state.selectedSaleId);
    root.querySelector("#sale-detail").innerHTML = selected ? detailMarkup(selected) : "";
    root.querySelector("#close-sale-detail")?.addEventListener("click", () => {
      state.selectedSaleId = null;
      root.querySelector("#sale-detail").replaceChildren();
    });
  }

  function renderPagination(elementId, report, kind) {
    const container = root.querySelector(`#${elementId}`);
    const page = report.page || 1;
    const pages = report.total_pages || 1;
    container.innerHTML = `<span>Halaman ${count(page)} dari ${count(pages)} · ${count(report.total_rows)} baris</span>
      <div><button class="secondary-button" data-page-kind="${kind}" data-page="${page - 1}" type="button" ${page <= 1 ? "disabled" : ""}>Sebelumnya</button>
      <button class="secondary-button" data-page-kind="${kind}" data-page="${page + 1}" type="button" ${page >= pages ? "disabled" : ""}>Berikutnya</button></div>`;
  }

  function renderRankings(rankings) {
    const groups = [
      ["Terlaris · unit dasar", "top_quantity", "quantity_sold", "quantity"],
      ["Pendapatan tertinggi", "top_revenue", "revenue", "money"],
      ["Laba kotor tertinggi", "top_gross_profit", "gross_profit", "money"],
      ["Margin tertinggi", "highest_margin", "margin_percent", "percent"],
      ["Margin terendah", "lowest_margin", "margin_percent", "percent"],
      ["Belum terjual", "unsold", "product_name", "name"],
      ["Jumlah terjual terendah", "lowest_quantity_sold", "quantity_sold", "quantity"],
    ];
    root.querySelector("#product-rankings").innerHTML = groups.map(([title, key, valueKey, kind]) => {
      const items = rankings[key] || [];
      const rows = items.map((item) => {
        const value = kind === "money" ? amount(item[valueKey])
          : kind === "quantity" ? quantity(item[valueKey], item.base_unit)
            : kind === "percent" ? formatPercent(item[valueKey])
              : "Belum terjual";
        const extra = kind === "money" ? `<td>${amount(item.gross_profit)}</td>` : "";
        return `<tr><td>${escapeHtml(item.product_name)}</td><td>${value}</td>${extra}</tr>`;
      });
      const headers = kind === "money" ? ["Produk", title, "Laba kotor"] : ["Produk", title];
      return `<section class="report-ranking"><h3>${title}</h3>${createTable(headers, rows, "Belum ada data pada rentang ini.")}</section>`;
    }).join("");
  }

  function renderProducts() {
    if (!state.products) return;
    const report = state.products;
    renderRankings(report.rankings || {});
    const rows = (report.rows || []).map((product) => `<tr>
      <td><strong>${escapeHtml(product.product_name)}</strong><small class="table-subtext">${product.is_active ? "Aktif" : "Arsip"} · ${escapeHtml(product.base_unit)}</small></td>
      <td>${quantity(product.quantity_sold, product.base_unit)}</td>
      <td>${amount(product.revenue)}</td>
      <td>${amount(product.gross_profit)}</td>
      <td>${product.margin_percent === null ? "—" : formatPercent(product.margin_percent)}</td>
      <td>${count(product.transaction_count)}</td>
    </tr>`);
    root.querySelector("#product-table").innerHTML = createTable(
      ["Produk", "Terjual (unit dasar)", "Pendapatan bersih", "Laba kotor", "Margin", "Transaksi"],
      rows,
      "Belum ada penjualan pada rentang ini.",
    );
    renderPagination("product-pagination", report, "products");
  }

  function renderInventory() {
    if (!state.inventory) return;
    const report = state.inventory;
    const summary = report.summary;
    root.querySelector("#inventory-summary").innerHTML = `
      <article class="metric-card"><span>Produk aktif</span><strong>${count(summary.active_products)}</strong></article>
      <article class="metric-card metric-card--alert"><span>Stok habis</span><strong>${count(summary.out_of_stock_count)}</strong></article>
      <article class="metric-card metric-card--alert"><span>Stok menipis</span><strong>${count(summary.low_stock_count)}</strong></article>
      <article class="metric-card"><span>Nilai persediaan</span><strong>${amount(summary.stock_value)}</strong><small>Harga modal batch aktif</small></article>
      <article class="metric-card"><span>Batch kedaluwarsa</span><strong>${count(report.expiration_summary.expired_count)}</strong></article>
      <article class="metric-card"><span>Stok tidak cocok dengan riwayat</span><strong>${count(summary.movement_mismatch_count)}</strong></article>
    `;
    const rows = (report.rows || []).map((item) => `<tr>
      <td><strong>${escapeHtml(item.product_name)}</strong><small class="table-subtext">${escapeHtml(item.base_unit)}</small></td>
      <td>${quantity(item.stock, item.base_unit)}</td>
      <td>${quantity(item.minimum_stock, item.base_unit)}</td>
      <td><span class="badge ${item.stock_status === "out" || item.stock_status === "low" ? "badge--danger" : "badge--success"}">${item.stock_status === "out" ? "Habis" : item.stock_status === "low" ? "Menipis" : "Normal"}</span></td>
      <td>${item.batch_stock_consistent ? quantity(item.batch_stock, item.base_unit) : '<span class="report-value-error">Tidak cocok</span>'}</td>
      <td>${item.movement_stock_consistent ? quantity(item.movement_stock, item.base_unit) : '<span class="report-value-error">Tidak cocok</span>'}</td>
      <td>${item.stock_value === null ? "Tidak tersedia" : amount(item.stock_value)}</td>
    </tr>`);
    root.querySelector("#inventory-table").innerHTML = createTable(
      ["Produk", "Stok", "Batas minimum", "Status", "Total batch", "Total pergerakan", "Nilai persediaan"],
      rows,
      "Belum ada produk aktif.",
    );
    renderPagination("inventory-pagination", report, "inventory");

    const alerts = report.expiration_summary.alerts || [];
    const batchLabels = getBatchLabels(alerts);
    const expirationRows = alerts.map((item, index) => `<tr>
      <td data-label="Produk / batch"><strong class="expiration-product-name">${escapeHtml(item.product_name)}</strong><small class="table-subtext expiration-batch" title="${escapeHtml(batchLabelTitle(item.batch_number))}">${escapeHtml(batchLabels[index])}</small></td>
      <td data-label="Jumlah">${quantity(item.quantity, item.base_unit)}</td>
      <td data-label="Kedaluwarsa">${escapeHtml(formatJakartaDate(item.expiration_date))}</td>
      <td data-label="Status"><span class="badge ${item.status === "expired" ? "badge--danger" : ""}">${item.status === "expired" ? "Lewat tanggal" : "Segera"}</span></td>
    </tr>`);
    root.querySelector("#expiration-table").innerHTML = createTable(
      ["Produk / batch", "Jumlah", "Kedaluwarsa", "Status"],
      expirationRows,
      "Tidak ada batch kedaluwarsa atau mendekati tanggal kedaluwarsa.",
      "expiration-table",
    );
    const warning = root.querySelector("#inventory-warning");
    const batchMismatch = Number(summary.inconsistent_product_count || 0);
    const movementMismatch = Number(summary.movement_mismatch_count || 0);
    const warnings = [];
    if (batchMismatch > 0) warnings.push(`${count(batchMismatch)} produk tidak cocok dengan total batch; nilainya tidak masuk valuasi.`);
    if (movementMismatch > 0) warnings.push(`${count(movementMismatch)} produk tidak cocok dengan total pergerakan stok.`);
    warning.hidden = warnings.length === 0;
    warning.textContent = warnings.join(" ");
  }

  function renderPhase9(report) {
    const salesRows = (report.sales_by_method || []).map((item) => `<tr>
      <td>${escapeHtml(paymentLabel(item.payment_method))}</td>
      <td>${count(item.transaction_count)}</td>
      <td>${amount(item.revenue)}</td>
    </tr>`);
    const paymentRows = (report.debt_payments || []).map((item) => `<tr>
      <td>${item.direction === "payable" ? "Pembayaran utang" : "Penerimaan piutang"}</td>
      <td>${amount(item.amount)}</td>
    </tr>`);
    const usage = report.internal_usage || {};
    const usageProductRows = (usage.by_product || []).map((item) => `<tr>
      <td>${escapeHtml(item.product_name)}</td>
      <td>${quantity(item.quantity, item.base_unit)}</td>
      <td>${count(item.usage_count)}</td>
      <td>${amount(item.total_cost)}</td>
    </tr>`);
    const usageRows = (usage.rows || []).map((item) => `<tr>
      <td>${escapeHtml(formatJakartaDate(item.usage_date))}</td>
      <td>${escapeHtml(item.product_name)}</td>
      <td>${quantity(item.quantity, item.unit_name)}</td>
      <td>${amount(item.total_cost)}</td>
    </tr>`);
    const purchases = report.purchase_records || {};
    const purchaseStatusRows = (purchases.by_payment_status || []).map((item) => `<tr>
      <td>${item.payment_status === "paid" ? "Tunai / sudah dibayar" : item.payment_status === "credit" ? "Kredit / masih menjadi utang" : "Status lama belum diketahui"}</td>
      <td>${count(item.transaction_count)}</td>
      <td>${amount(item.amount)}</td>
    </tr>`);
    root.querySelector("#phase9-report").innerHTML = `
      <div class="phase9-report-grid">
        <section><h3>Penjualan dan uang diterima</h3><div class="metric-grid report-summary">
          <article class="metric-card"><span>Uang diterima dari penjualan</span><strong>${amount(report.cash_received_total || "0")}</strong></article>
          <article class="metric-card"><span>Penjualan kredit (belum diterima)</span><strong>${amount(report.credit_sales_total || "0")}</strong></article>
        </div><p>Tunai, transfer, dan QRIS dihitung sebagai sudah dibayar. Penjualan kredit adalah piutang, bukan uang yang diterima.</p>
        ${Number(report.unreconciled_legacy_credit_sales_count) > 0 ? `<p class="analytics-warning">${count(report.unreconciled_legacy_credit_sales_count)} transaksi kredit lama belum dicocokkan. Nilai transaksi ${amount(report.unreconciled_legacy_credit_sales_value)} bukan saldo piutang terverifikasi; periksa dan catat sisa yang sebenarnya secara manual.</p>` : ""}
        ${createTable(["Metode", "Transaksi", "Omzet"], salesRows, "Belum ada transaksi pada rentang ini.")}</section>
        <section><h3>Pembayaran utang / piutang</h3>${createTable(["Jenis", "Jumlah"], paymentRows, "Belum ada pembayaran pada rentang ini.")}</section>
        <section><h3>Pembelian menurut pembayaran</h3>${createTable(["Status", "Transaksi", "Jumlah"], purchaseStatusRows, "Belum ada pembelian pada rentang ini.")}<small class="muted">${escapeHtml(purchases.note || "")}</small></section>
        <section><h3>Pemakaian sendiri per produk</h3><p>Nilai modal barang dipakai: <strong>${amount(usage.total_value || "0")}</strong></p>${createTable(["Produk", "Jumlah (satuan dasar)", "Kali dipakai", "Nilai modal"], usageProductRows, "Belum ada pemakaian pada rentang ini.")}</section>
        <section><h3>Rincian pemakaian</h3>${createTable(["Tanggal", "Produk", "Jumlah", "Nilai modal"], usageRows, "Belum ada pemakaian pada rentang ini.")}</section>
      </div>`;
  }

  async function loadSales(page = 1) {
    const report = await getOwnerSalesReport({ ...(state.appliedFilters || filters()), page, pageSize: SALES_PAGE_SIZE });
    state.sales = report;
    state.selectedSaleId = null;
    renderSales();
  }

  async function loadProducts(page = 1) {
    const { from, to } = state.appliedFilters || filters();
    state.products = await getOwnerProductAnalytics(from, to, page, REPORT_PAGE_SIZE);
    renderProducts();
  }

  async function loadInventory(page = 1) {
    state.inventory = await getOwnerInventoryReport(page, REPORT_PAGE_SIZE);
    renderInventory();
  }

  async function applyFilters() {
    if (state.loading) return;
    setError("");
    try {
      const current = filters();
      validateDates(current);
      state.loading = true;
      setStatus("Memuat laporan...");
      root.querySelector("#report-apply").disabled = true;
      const [sales, products, inventory] = await Promise.all([
        getOwnerSalesReport({ ...current, page: 1, pageSize: SALES_PAGE_SIZE }),
        getOwnerProductAnalytics(current.from, current.to, 1, REPORT_PAGE_SIZE),
        getOwnerInventoryReport(1, REPORT_PAGE_SIZE),
      ]);
      state.sales = sales;
      state.products = products;
      state.inventory = inventory;
      state.appliedFilters = current;
      state.selectedSaleId = null;
      renderSales();
      renderProducts();
      renderInventory();
      try {
        const phase9 = await getOwnerPhase9Report(current.from, current.to);
        renderPhase9(phase9);
      } catch {
        root.querySelector("#phase9-report").innerHTML =
          '<p class="muted analytics-empty">Ringkasan utang dan pemakaian belum tersedia. Pastikan migration 012 dan 013 sudah dijalankan.</p>';
      }
      setStatus(`Laporan ${formatJakartaDate(current.from)} – ${formatJakartaDate(current.to)} dimuat.`);
    } catch (error) {
      setError(error.message || "Gagal memuat laporan.");
      setStatus("");
    } finally {
      state.loading = false;
      root.querySelector("#report-apply").disabled = false;
    }
  }

  async function exportSales(grossProfitOnly = false) {
    if (state.exporting) return;
    state.exporting = true;
    root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = true; });
    setError("");
    setStatus("Menyiapkan file Excel...");
    try {
      const current = state.appliedFilters || filters();
      validateDates(current);
      const sales = await getAllSalesReport(current);
      const headers = grossProfitOnly
        ? ["No. transaksi", "Tanggal", "Produk", "Jumlah", "Satuan", "Pendapatan setelah diskon (Rp)", "Laba kotor (Rp)"]
        : ["No. transaksi", "Tanggal", "Metode pembayaran", "Produk", "Jumlah", "Satuan", "Faktor konversi", "Harga satuan (Rp)", "Subtotal (Rp)", "Diskon (Rp)", "Omzet bersih (Rp)", "Laba kotor (Rp)"];
      const details = sales.flatMap((sale) => (sale.items || []).map((item) => grossProfitOnly
        ? [sale.reference_number || sale.sale_id, formatJakartaDateTime(sale.created_at), item.product_name, toExcelNumber(item.quantity), item.unit_name, toExcelNumber(item.total), toExcelNumber(item.gross_profit)]
        : [sale.reference_number || sale.sale_id, formatJakartaDateTime(sale.created_at), paymentLabel(sale.payment_method), item.product_name, toExcelNumber(item.quantity), item.unit_name, toExcelNumber(item.conversion_factor), toExcelNumber(item.unit_price), toExcelNumber(item.subtotal), toExcelNumber(item.discount_amount), toExcelNumber(item.total), toExcelNumber(item.gross_profit)]));
      await writeWorkbook(
        grossProfitOnly ? "laporan-laba-kotor.xlsx" : "laporan-penjualan.xlsx",
        grossProfitOnly ? "Laba Kotor" : "Penjualan",
        headers,
        details,
        grossProfitOnly
          ? { 3: EXCEL_QUANTITY_FORMAT, 5: EXCEL_CURRENCY_FORMAT, 6: EXCEL_CURRENCY_FORMAT }
          : { 4: EXCEL_QUANTITY_FORMAT, 6: EXCEL_QUANTITY_FORMAT, 7: EXCEL_CURRENCY_FORMAT, 8: EXCEL_CURRENCY_FORMAT, 9: EXCEL_CURRENCY_FORMAT, 10: EXCEL_CURRENCY_FORMAT, 11: EXCEL_CURRENCY_FORMAT },
      );
      setStatus(`${count(sales.length)} transaksi diekspor.`);
    } catch (error) {
      setError(error.message || "Gagal membuat file Excel.");
      setStatus("");
    } finally {
      state.exporting = false;
      root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = false; });
    }
  }

  async function exportProducts() {
    if (state.exporting) return;
    state.exporting = true;
    root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = true; });
    setError("");
    setStatus("Menyiapkan file produk...");
    try {
      const { from, to } = state.appliedFilters || filters();
      validateDates({ from, to });
      const products = await getAllProductAnalytics(from, to);
      const rows = products.map((product) => [
        product.product_name,
        product.is_active ? "Aktif" : "Arsip",
        product.base_unit,
        toExcelNumber(product.quantity_sold),
        toExcelNumber(product.revenue),
        toExcelNumber(product.gross_profit),
        product.margin_percent === null ? "" : toExcelNumber(product.margin_percent),
        toExcelNumber(product.transaction_count),
      ]);
      await writeWorkbook("laporan-produk-terlaris.xlsx", "Produk", [
        "Produk", "Status", "Satuan dasar", "Terjual (unit dasar)", "Pendapatan bersih (Rp)", "Laba kotor (Rp)", "Margin (%)", "Jumlah transaksi",
      ], rows, {
        3: EXCEL_QUANTITY_FORMAT,
        4: EXCEL_CURRENCY_FORMAT,
        5: EXCEL_CURRENCY_FORMAT,
        6: EXCEL_PERCENT_FORMAT,
        7: "#,##0",
      });
      setStatus(`${count(products.length)} produk diekspor.`);
    } catch (error) {
      setError(error.message || "Gagal membuat file Excel produk.");
      setStatus("");
    } finally {
      state.exporting = false;
      root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = false; });
    }
  }

  async function exportInventory() {
    if (state.exporting) return;
    state.exporting = true;
    root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = true; });
    setError("");
    setStatus("Menyiapkan file stok...");
    try {
      const report = await getAllInventoryReport();
      const rows = report.map((item) => [
        item.product_name,
        item.base_unit,
        toExcelNumber(item.stock),
        toExcelNumber(item.minimum_stock),
        item.stock_status === "out" ? "Habis" : item.stock_status === "low" ? "Menipis" : "Normal",
        toExcelNumber(item.batch_stock),
        item.batch_stock_consistent ? "Ya" : "Tidak",
        toExcelNumber(item.movement_stock),
        item.movement_stock_consistent ? "Ya" : "Tidak",
        item.stock_value === null ? "Tidak tersedia" : toExcelNumber(item.stock_value),
      ]);
      await writeWorkbook("laporan-stok.xlsx", "Stok", [
        "Produk", "Satuan dasar", "Stok", "Batas minimum", "Status", "Total stok batch", "Batch cocok", "Total pergerakan", "Pergerakan cocok", "Nilai persediaan (Rp)",
      ], rows, {
        2: EXCEL_QUANTITY_FORMAT,
        3: EXCEL_QUANTITY_FORMAT,
        5: EXCEL_QUANTITY_FORMAT,
        7: EXCEL_QUANTITY_FORMAT,
        9: EXCEL_CURRENCY_FORMAT,
      });
      setStatus(`${count(report.length)} produk diekspor.`);
    } catch (error) {
      setError(error.message || "Gagal membuat file Excel stok.");
      setStatus("");
    } finally {
      state.exporting = false;
      root.querySelectorAll("[id^='export-']").forEach((button) => { button.disabled = false; });
    }
  }

  root.querySelector("#report-apply").addEventListener("click", applyFilters);
  ["#report-from", "#report-to", "#report-payment", "#report-search"].forEach((selector) => {
    root.querySelector(selector).addEventListener("input", () => {
      if (state.appliedFilters) setStatus("Filter berubah. Tekan Terapkan untuk memperbarui tabel dan export.");
    });
    root.querySelector(selector).addEventListener("change", () => {
      if (state.appliedFilters) setStatus("Filter berubah. Tekan Terapkan untuk memperbarui tabel dan export.");
    });
  });
  root.querySelector("#export-sales").addEventListener("click", () => exportSales(false));
  root.querySelector("#export-gross-profit").addEventListener("click", () => exportSales(true));
  root.querySelector("#export-products").addEventListener("click", exportProducts);
  root.querySelector("#export-inventory").addEventListener("click", exportInventory);
  root.addEventListener("click", async (event) => {
    const detailButton = event.target.closest("[data-open-sale]");
    if (detailButton) {
      state.selectedSaleId = detailButton.dataset.openSale;
      renderSales();
      return;
    }
    const pageButton = event.target.closest("[data-page-kind]");
    if (!pageButton || pageButton.disabled || state.loading) return;
    const page = Number(pageButton.dataset.page);
    const kind = pageButton.dataset.pageKind;
    try {
      state.loading = true;
      setError("");
      setStatus("Memuat halaman...");
      if (kind === "sales") await loadSales(page);
      if (kind === "products") await loadProducts(page);
      if (kind === "inventory") await loadInventory(page);
      setStatus("");
    } catch (error) {
      setError(error.message || "Gagal memuat halaman laporan.");
    } finally {
      state.loading = false;
    }
  });

  applyFilters();
  return root;
}
