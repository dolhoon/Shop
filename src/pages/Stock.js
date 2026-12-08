import { notify } from "../components/Notification.js";
import { adjustStock, listRecentStockMovements, listStockProducts } from "../services/stockService.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { formatQuantity } from "../utils/numberFormat.js";
import { isQuantityValid, quantityInputAttributes } from "../utils/quantity.js";
import { compareDecimal, divideDecimal, multiplyDecimal } from "../utils/decimal.js";

const MOVEMENT_LABELS = {
  stock_in: "Stok masuk",
  stock_out: "Stok keluar",
  adjustment: "Penyesuaian",
  internal_usage: "Pemakaian sendiri",
  damaged: "Rusak",
  expired: "Kedaluwarsa",
};

function formatStockDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Tanggal tidak tersedia";
  return new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(date);
}

export function Stock(profile) {
  const root = document.createElement("section");
  root.className = "stock-page";
  root.innerHTML = `
    <div class="page-toolbar">
      <label class="search-field">
        <span class="sr-only">Cari nama atau barcode produk</span>
        <input id="stock-search" type="search" placeholder="Cari nama atau barcode..." />
      </label>
    </div>

    <section class="panel">
      <header class="panel__header">
        <div><span class="eyebrow">Persediaan</span><h2>Stok produk</h2>${profile?.role === "owner" ? '<p class="muted">Atur atau ubah isi per satuan dari Produk → Satuan & harga.</p>' : ""}</div>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Produk</th><th>Stok / satuan lain</th><th>Batas minimum</th><th>Status</th><th>Aksi</th></tr></thead>
          <tbody id="stock-products-body"><tr><td colspan="5" class="table-message">Memuat stok...</td></tr></tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <header class="panel__header">
        <div><span class="eyebrow">Koreksi inventaris</span><h2>Penyesuaian stok</h2><p class="muted">Masukkan jumlah stok hasil penghitungan fisik. Perubahan disimpan melalui RPC transaksi atomik.</p></div>
      </header>
      <form id="stock-adjust-form" class="entity-form" novalidate>
        <fieldset id="stock-adjust-fields" disabled>
          <label><span>Produk *</span><select id="stock-adjust-product" required><option value="">Pilih produk</option></select></label>
          <label><span>Satuan untuk menghitung *</span><select id="stock-adjust-unit" required disabled><option value="">Pilih produk dahulu</option></select><small>Isi setiap satuan sudah diatur per produk.</small></label>
          <p id="stock-current" class="form-note">Pilih produk untuk melihat stok saat ini.</p>
          <label><span>Jumlah stok hasil penghitungan *</span><input id="stock-corrected-quantity" type="number" min="0" step="1" inputmode="numeric" required /><small>Masukkan jumlah sesuai satuan yang dipilih.</small></label>
          <label><span>Alasan *</span><textarea id="stock-adjust-reason" maxlength="500" rows="3" required placeholder="Contoh: hasil penghitungan fisik"></textarea></label>
          <p id="stock-adjust-error" class="form-error" role="alert"></p>
          <button id="stock-adjust-submit" class="primary-button" type="submit">Simpan penyesuaian</button>
        </fieldset>
      </form>
    </section>

    <section class="panel">
      <header class="panel__header">
        <div><span class="eyebrow">Riwayat</span><h2>Pergerakan stok terbaru</h2><p class="muted">Menampilkan maksimal 50 pergerakan terbaru.</p></div>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Waktu</th><th>Produk</th><th>Jenis</th><th>Perubahan</th><th>Sebelum</th><th>Sesudah</th><th>Catatan</th></tr></thead>
          <tbody id="stock-movements-body"><tr><td colspan="7" class="table-message">Memuat riwayat...</td></tr></tbody>
        </table>
      </div>
    </section>
  `;

  const productBody = root.querySelector("#stock-products-body");
  const movementBody = root.querySelector("#stock-movements-body");
  const productSelect = root.querySelector("#stock-adjust-product");
  const unitSelect = root.querySelector("#stock-adjust-unit");
  const quantityInput = root.querySelector("#stock-corrected-quantity");
  const reasonInput = root.querySelector("#stock-adjust-reason");
  const formError = root.querySelector("#stock-adjust-error");
  const formFields = root.querySelector("#stock-adjust-fields");
  const searchInput = root.querySelector("#stock-search");
  const submitButton = root.querySelector("#stock-adjust-submit");
  let products = [];
  let movements = [];
  let adjustingStock = false;
  let pendingAdjustment = null;

  function activeProducts() {
    return products.filter((product) => product.is_active);
  }

  function selectedProduct() {
    return activeProducts().find((product) => product.id === productSelect.value);
  }

  function productUnits(product) {
    return [...(product?.product_units || [])].sort((a, b) => Number(b.is_base) - Number(a.is_base));
  }

  function renderProducts() {
    const term = searchInput.value.trim().toLocaleLowerCase("id-ID");
    const rows = activeProducts().filter((product) =>
      !term ||
      product.name.toLocaleLowerCase("id-ID").includes(term) ||
      String(product.barcode || "").toLocaleLowerCase("id-ID").includes(term),
    );

    productBody.innerHTML = rows.length
      ? rows.map((product) => {
        const stock = String(product.stock);
        const minimum = String(product.minimum_stock);
        const isOut = compareDecimal(stock, "0", 6) <= 0;
        const isLow = !isOut && compareDecimal(minimum, "0", 6) > 0 &&
          compareDecimal(stock, minimum, 6) <= 0;
        const label = isOut ? "Habis" : isLow ? "Menipis" : "Normal";
        const badge = isOut || isLow ? "badge--danger" : "badge--success";
        return `<tr>
          <td><strong>${escapeHtml(product.name)}</strong><small class="table-subtext">${escapeHtml(product.barcode || "Tanpa barcode")}</small></td>
          <td><strong>${formatQuantity(stock)} ${escapeHtml(product.unit)}</strong>${productUnits(product).filter((unit) => !unit.is_base).map((unit) => `<small class="table-subtext">${formatQuantity(divideDecimal(stock, unit.conversion_factor, 6))} ${escapeHtml(unit.name)}</small>`).join("")}</td>
          <td>${formatQuantity(minimum)} ${escapeHtml(product.unit)}</td>
          <td><span class="badge ${badge}">${label}</span></td>
          <td><button class="text-button" type="button" data-adjust-product="${escapeHtml(product.id)}">Sesuaikan</button></td>
        </tr>`;
      }).join("")
      : '<tr><td colspan="5" class="table-message">Tidak ada produk aktif yang cocok.</td></tr>';

    const selectedId = productSelect.value;
    productSelect.innerHTML = `<option value="">Pilih produk</option>${activeProducts()
      .map((product) => `<option value="${escapeHtml(product.id)}">${escapeHtml(product.name)}</option>`)
      .join("")}`;
    if (activeProducts().some((product) => product.id === selectedId)) {
      productSelect.value = selectedId;
    } else {
      productSelect.value = "";
      updateSelectedProduct();
    }
  }

  function renderMovements() {
    const productNames = new Map(products.map((product) => [product.id, product.name]));
    movementBody.innerHTML = movements.length
      ? movements.map((movement) => `<tr>
        <td>${escapeHtml(formatStockDate(movement.created_at))}</td>
        <td>${escapeHtml(productNames.get(movement.product_id) || "Produk tidak tersedia")}</td>
        <td>${escapeHtml(MOVEMENT_LABELS[movement.movement_type] || movement.movement_type)}</td>
        <td>${formatQuantity(movement.transaction_quantity)} ${escapeHtml(movement.unit_name_snapshot)}<small class="table-subtext">${formatQuantity(movement.quantity_change)} satuan dasar</small></td>
        <td>${formatQuantity(movement.previous_stock)}</td>
        <td>${formatQuantity(movement.new_stock)}</td>
        <td>${escapeHtml(movement.notes || "—")}</td>
      </tr>`).join("")
      : '<tr><td colspan="7" class="table-message">Belum ada pergerakan stok.</td></tr>';
  }

  function updateSelectedProduct() {
    const product = selectedProduct();
    const currentText = root.querySelector("#stock-current");
    if (!product) {
      quantityInput.value = "";
      quantityInput.step = "1";
      quantityInput.inputMode = "numeric";
      currentText.textContent = "Pilih produk untuk melihat stok saat ini.";
      unitSelect.innerHTML = '<option value="">Pilih produk dahulu</option>';
      unitSelect.disabled = true;
      return;
    }
    const units = productUnits(product);
    const previousUnitId = unitSelect.value;
    unitSelect.innerHTML = units.map((unit) => `<option value="${escapeHtml(unit.id)}">${escapeHtml(unit.name)} (${formatQuantity(unit.conversion_factor)} ${escapeHtml(product.unit)})</option>`).join("");
    unitSelect.disabled = units.length <= 1;
    if (units.some((unit) => unit.id === previousUnitId)) unitSelect.value = previousUnitId;
    else unitSelect.value = units.find((unit) => unit.is_base)?.id || units[0]?.id || "";
    updateCountUnit(product);
  }

  function updateCountUnit(product = selectedProduct()) {
    const unit = productUnits(product).find((item) => item.id === unitSelect.value);
    if (!product || !unit) return;
    const attributes = quantityInputAttributes(unit.name);
    quantityInput.step = attributes.step;
    quantityInput.min = "0";
    quantityInput.inputMode = attributes.inputmode;
    const stockInUnit = divideDecimal(String(product.stock), unit.conversion_factor, 6);
    quantityInput.value = stockInUnit;
    const currentText = root.querySelector("#stock-current");
    currentText.textContent = `Stok tersedia: ${formatQuantity(product.stock)} ${product.unit} · setara ${formatQuantity(stockInUnit)} ${unit.name}.`;
  }

  async function load() {
    productBody.innerHTML = '<tr><td colspan="5" class="table-message">Memuat stok...</td></tr>';
    movementBody.innerHTML = '<tr><td colspan="7" class="table-message">Memuat riwayat...</td></tr>';
    formFields.disabled = true;
    const [productResult, movementResult] = await Promise.allSettled([
      listStockProducts(),
      listRecentStockMovements(),
    ]);

    if (productResult.status === "rejected") {
      productBody.innerHTML = `<tr><td colspan="5" class="table-message table-message--error">${escapeHtml(productResult.reason?.message || "Gagal memuat stok.")}</td></tr>`;
      notify(productResult.reason?.message || "Gagal memuat stok produk.", "error");
      return;
    }
    products = productResult.value;
    renderProducts();
    formFields.disabled = false;

    if (movementResult.status === "fulfilled") {
      movements = movementResult.value;
      renderMovements();
    } else {
      movements = [];
      movementBody.innerHTML = `<tr><td colspan="7" class="table-message table-message--error">${escapeHtml(movementResult.reason?.message || "Gagal memuat riwayat stok.")}</td></tr>`;
      notify(`Stok produk tersedia, tetapi riwayat gagal dimuat. ${movementResult.reason?.message || ""}`.trim(), "error");
    }
  }

  searchInput.addEventListener("input", renderProducts);
  productSelect.addEventListener("change", updateSelectedProduct);
  unitSelect.addEventListener("change", () => updateCountUnit());
  productBody.addEventListener("click", (event) => {
    const button = event.target.closest("[data-adjust-product]");
    if (!button) return;
    productSelect.value = button.dataset.adjustProduct;
    updateSelectedProduct();
    productSelect.focus();
  });

  root.querySelector("#stock-adjust-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (adjustingStock) return;
    formError.textContent = "";
    const product = selectedProduct();
    const correctedQuantity = quantityInput.value;
    const unit = productUnits(product).find((item) => item.id === unitSelect.value);
    const reason = reasonInput.value.trim();
    if (!product) {
      formError.textContent = "Pilih produk aktif yang akan disesuaikan.";
      return;
    }
    if (!unit || !isQuantityValid(correctedQuantity, unit.name, { min: "0" })) {
      formError.textContent = "Jumlah stok harus nol atau lebih dan sesuai presisi satuan yang dipilih.";
      return;
    }
    if (!reason) {
      formError.textContent = "Alasan penyesuaian wajib diisi.";
      return;
    }
    const correctedBaseQuantity = multiplyDecimal(correctedQuantity, unit.conversion_factor, 6, 6, 6);
    if (compareDecimal(correctedBaseQuantity, String(product.stock), 6) === 0) {
      formError.textContent = "Jumlah baru sama dengan stok saat ini; tidak ada perubahan untuk disimpan.";
      return;
    }

    const requestPayload = JSON.stringify([product.id, unit.id, correctedQuantity, reason]);
    if (!pendingAdjustment || pendingAdjustment.payload !== requestPayload) {
      pendingAdjustment = { payload: requestPayload, requestId: crypto.randomUUID() };
    }
    adjustingStock = true;
    submitButton.disabled = true;
    submitButton.textContent = "Menyimpan...";
    let saved;
    try {
      saved = await adjustStock(product.id, unit.id, correctedQuantity, reason, pendingAdjustment.requestId);
      pendingAdjustment = null;
    } catch (error) {
      formError.textContent = error.message || "Penyesuaian stok gagal. Stok tidak diubah.";
      notify(formError.textContent, "error");
      return;
    } finally {
      adjustingStock = false;
      submitButton.disabled = false;
      submitButton.textContent = "Simpan penyesuaian";
    }

    product.stock = saved.stock;
    product.updated_at = saved.updated_at;
    updateSelectedProduct();
    renderProducts();
    reasonInput.value = "";
    notify("Penyesuaian stok berhasil disimpan.");
    try {
      movements = await listRecentStockMovements();
      renderMovements();
    } catch (error) {
      movementBody.innerHTML = `<tr><td colspan="7" class="table-message table-message--error">${escapeHtml(error.message || "Penyesuaian tersimpan, tetapi riwayat gagal dimuat.")}</td></tr>`;
      notify(`Penyesuaian tersimpan, tetapi riwayat gagal dimuat. ${error.message || ""}`.trim(), "error");
    }
  });

  load();
  return root;
}
