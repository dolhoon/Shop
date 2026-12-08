import { notify } from "../components/Notification.js";
import { createPurchase, listRecentPurchases } from "../services/purchaseService.js";
import { listProducts } from "../services/productService.js";
import { listSuppliers } from "../services/supplierService.js";
import { calculateSubtotal, isDecimalValue, multiplyDecimal, sumMoney } from "../utils/decimal.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { formatRupiah } from "../utils/currency.js";
import { getStorePreferences } from "../services/settingsService.js";
import { formatQuantity } from "../utils/numberFormat.js";
import { isQuantityValid, quantityInputAttributes } from "../utils/quantity.js";
import {
  bindPriceInputSteppers,
  DEFAULT_PRICE_SHORTCUTS,
  priceInputMarkup,
} from "../utils/priceInput.js";

export function Purchases() {
  const root = document.createElement("section");
  root.innerHTML = `
    <section class="panel purchase-form-panel">
      <header class="panel__header">
        <div><span class="eyebrow">Stok masuk</span><h2>Catat pembelian</h2></div>
      </header>
      <form class="purchase-form" id="purchase-form" novalidate>
        <div class="form-grid">
          <label><span>Pemasok *</span><select name="supplier_id" required><option value="">Memuat pemasok...</option></select></label>
          <label><span>Tanggal pembelian *</span><input name="purchase_date" type="date" required /></label>
          <label><span>Nomor referensi / invoice</span><input name="reference_number" maxlength="120" /></label>
          <label><span>Status pembayaran *</span><select name="payment_status"><option value="paid">Tunai / sudah dibayar</option><option value="credit">Kredit / masih menjadi utang</option></select><small>Pembelian kredit otomatis dicatat sebagai utang toko.</small></label>
          <label id="purchase-due-date-field" hidden><span>Jatuh tempo pembayaran</span><input name="due_date" type="date" /></label>
        </div>
        <div class="purchase-items-heading">
          <h3>Barang</h3><button class="secondary-button" id="add-purchase-line" type="button">Tambah barang</button>
        </div>
        <div class="purchase-lines" id="purchase-lines"></div>
        <div class="purchase-total"><span>Total pembelian</span><strong id="purchase-total">Rp0</strong></div>
        <p class="form-error" id="purchase-error" role="alert"></p>
        <div class="form-actions"><button class="primary-button" id="save-purchase" type="submit">Simpan pembelian</button></div>
      </form>
    </section>
    <section class="panel purchase-history-panel">
      <header class="panel__header">
        <div><span class="eyebrow">Catatan terbaru</span><h2>Riwayat pembelian</h2></div>
        <span class="muted">50 transaksi terakhir</span>
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Tanggal</th><th>Pemasok</th><th>Referensi</th><th>Status bayar</th><th>Barang</th><th>Total</th></tr></thead>
          <tbody id="purchases-body"><tr><td colspan="6" class="table-message">Memuat pembelian...</td></tr></tbody>
        </table>
      </div>
    </section>
  `;

  const form = root.querySelector("#purchase-form");
  const linesRoot = root.querySelector("#purchase-lines");
  const historyBody = root.querySelector("#purchases-body");
  let suppliers = [];
  let products = [];
  let priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
  let pendingPurchaseRequest = null;

  function productOptions() {
    return `<option value="">Pilih produk</option>${products
      .filter((product) => product.is_active)
      .map((product) => `<option value="${product.id}">${escapeHtml(product.name)}</option>`)
      .join("")}`;
  }

  function unitOptions(product, selectedId = "") {
    return `<option value="">Pilih satuan</option>${(product?.product_units || [])
      .map((unit) => `<option value="${unit.id}" data-factor="${escapeHtml(unit.conversion_factor)}" ${unit.id === selectedId ? "selected" : ""}>${escapeHtml(unit.name)} (${formatQuantity(unit.conversion_factor)} ${escapeHtml(product.unit)})</option>`)
      .join("")}`;
  }

  function addLine() {
    const line = document.createElement("div");
    line.className = "purchase-line";
    line.innerHTML = `
      <div class="purchase-line__fields">
        <label><span>Produk *</span><select class="line-product">${productOptions()}</select></label>
        <label><span>Satuan beli *</span><select class="line-unit" disabled><option value="">Pilih produk dahulu</option></select></label>
        <label><span>Jumlah *</span><input class="line-quantity" type="number" min="1" step="1" inputmode="numeric" placeholder="0" /></label>
        <label><span>Harga modal per satuan (Rp) *</span>${priceInputMarkup({ className: "line-price", value: "", ariaLabel: "Harga modal per satuan", shortcuts: priceShortcuts })}<small>Harga yang dibayar atau ditagihkan pemasok untuk satu satuan.</small></label>
        <label><span>Nomor batch</span><input class="line-batch" maxlength="100" placeholder="Opsional" /></label>
        <label><span>Kedaluwarsa</span><input class="line-expiration" type="date" /></label>
      </div>
      <div class="purchase-line__footer"><span class="line-conversion muted"></span><strong class="line-subtotal">Rp0</strong><button class="text-button row-action row-action--danger remove-purchase-line" type="button">Hapus</button></div>
    `;
    linesRoot.append(line);
    updateLine(line);
  }

  function updateLine(line) {
    const productId = line.querySelector(".line-product").value;
    const product = products.find((item) => item.id === productId);
    const unitSelect = line.querySelector(".line-unit");
    const selectedUnit = unitSelect.value;
    if (product) {
      unitSelect.disabled = false;
      unitSelect.innerHTML = unitOptions(product, (product.product_units || []).some((unit) => unit.id === selectedUnit) ? selectedUnit : "");
    } else {
      unitSelect.disabled = true;
      unitSelect.innerHTML = '<option value="">Pilih produk dahulu</option>';
    }

    const unit = product?.product_units?.find((item) => item.id === unitSelect.value);
    const quantityInput = line.querySelector(".line-quantity");
    const quantity = quantityInput.value;
    const quantityAttributes = quantityInputAttributes(unit?.name || product?.unit || "pcs", { positive: true });
    quantityInput.step = quantityAttributes.step;
    quantityInput.min = quantityAttributes.min;
    quantityInput.inputMode = quantityAttributes.inputmode;
    const price = line.querySelector(".line-price").value;
    const conversionText = line.querySelector(".line-conversion");
    const subtotalText = line.querySelector(".line-subtotal");
    try {
      if (unit && quantity && isQuantityValid(quantity, unit.name, { min: quantityAttributes.min })) {
        conversionText.textContent = `Stok bertambah ${formatQuantity(multiplyDecimal(quantity, unit.conversion_factor, 6, 6, 6))} ${product.unit}`;
      } else {
        conversionText.textContent = "";
      }
      subtotalText.textContent = formatRupiah(
        price && quantity && isDecimalValue(price, 4, { min: "0" }) && isQuantityValid(quantity, unit?.name || product?.unit || "pcs", { min: quantityAttributes.min })
          ? calculateSubtotal(quantity, price)
          : "0",
      );
    } catch (error) {
      conversionText.textContent = error.message;
      subtotalText.textContent = "—";
    }
    updateTotal();
  }

  function updateTotal() {
    const subtotals = [...linesRoot.querySelectorAll(".purchase-line")].map((line) => {
      const quantity = line.querySelector(".line-quantity").value;
      const price = line.querySelector(".line-price").value;
      const product = products.find((item) => item.id === line.querySelector(".line-product").value);
      const unit = product?.product_units?.find((item) => item.id === line.querySelector(".line-unit").value);
      const quantityMinimum = quantityInputAttributes(unit?.name || product?.unit || "pcs", { positive: true }).min;
      if (!quantity || !price || !isQuantityValid(quantity, unit?.name || product?.unit || "pcs", { min: quantityMinimum }) || !isDecimalValue(price, 4, { min: "0" })) return "0";
      return calculateSubtotal(quantity, price);
    });
    root.querySelector("#purchase-total").textContent = formatRupiah(sumMoney(subtotals));
  }

  function renderHistory(purchases) {
    if (!purchases.length) {
      historyBody.innerHTML = '<tr><td colspan="6" class="table-message">Belum ada transaksi pembelian.</td></tr>';
      return;
    }
    historyBody.innerHTML = purchases.map((purchase) => {
      const names = (purchase.purchase_items || [])
        .map((item) => `${item.products?.name || "Produk"} (${formatQuantity(item.transaction_quantity)} ${item.unit_name_snapshot})`)
        .join(", ");
      return `<tr>
        <td>${escapeHtml(purchase.purchase_date)}</td>
        <td>${escapeHtml(purchase.suppliers?.name || "Tanpa pemasok")}</td>
        <td>${escapeHtml(purchase.reference_number || "-")}</td>
        <td>${purchase.payment_status === "credit" ? "Kredit / utang" : purchase.payment_status === "paid" ? "Tunai / dibayar" : "Belum diketahui"}</td>
        <td>${escapeHtml(names || "-")}</td>
        <td>${formatRupiah(purchase.total_amount)}</td>
      </tr>`;
    }).join("");
  }

  async function loadHistory() {
    historyBody.innerHTML = '<tr><td colspan="6" class="table-message">Memuat pembelian...</td></tr>';
    try {
      renderHistory(await listRecentPurchases());
    } catch (error) {
      historyBody.innerHTML = `<tr><td colspan="6" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat riwayat pembelian.")}</td></tr>`;
      notify(error.message || "Gagal memuat riwayat pembelian.", "error");
    }
  }

  async function initialize() {
    try {
      const [supplierResult, productResult, preferencesResult] = await Promise.allSettled([
        listSuppliers(),
        listProducts(),
        getStorePreferences(),
      ]);
      if (supplierResult.status === "rejected") throw supplierResult.reason;
      if (productResult.status === "rejected") throw productResult.reason;
      suppliers = supplierResult.value;
      products = productResult.value;
      if (preferencesResult.status === "fulfilled") {
        priceShortcuts = (preferencesResult.value.price_shortcuts || DEFAULT_PRICE_SHORTCUTS).map(String);
      } else {
        priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
        notify(
          `Shortcut harga toko gagal dimuat; pembelian tetap dapat digunakan dengan nilai bawaan. ${preferencesResult.reason?.message || ""}`.trim(),
          "error",
        );
      }
      const supplierSelect = form.querySelector('[name="supplier_id"]');
      supplierSelect.innerHTML = `<option value="">Pilih pemasok</option>${suppliers.map((supplier) => `<option value="${supplier.id}">${escapeHtml(supplier.name)}</option>`).join("")}`;
      const date = new Date();
      form.querySelector('[name="purchase_date"]').value = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");
      addLine();
      await loadHistory();
    } catch (error) {
      root.querySelector("#purchase-error").textContent = error.message || "Gagal memuat data pembelian.";
      notify(error.message || "Gagal memuat data pembelian.", "error");
      historyBody.innerHTML = `<tr><td colspan="6" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat pembelian.")}</td></tr>`;
    }
  }

  root.querySelector("#add-purchase-line").addEventListener("click", addLine);
  form.querySelector('[name="payment_status"]').addEventListener("change", (event) => {
    root.querySelector("#purchase-due-date-field").hidden = event.target.value !== "credit";
    if (event.target.value !== "credit") pendingPurchaseRequest = null;
  });
  bindPriceInputSteppers(linesRoot);
  linesRoot.addEventListener("input", (event) => {
    const line = event.target.closest(".purchase-line");
    if (line) updateLine(line);
  });
  linesRoot.addEventListener("change", (event) => {
    const line = event.target.closest(".purchase-line");
    if (line) updateLine(line);
  });
  linesRoot.addEventListener("click", (event) => {
    const removeButton = event.target.closest(".remove-purchase-line");
    if (!removeButton) return;
    const line = removeButton.closest(".purchase-line");
    if (linesRoot.children.length > 1) line.remove();
    else {
      line.querySelector(".line-product").value = "";
      line.querySelector(".line-unit").innerHTML = '<option value="">Pilih produk dahulu</option>';
      line.querySelector(".line-unit").disabled = true;
      line.querySelector(".line-quantity").value = "";
      line.querySelector(".line-price").value = "";
      line.querySelector(".line-batch").value = "";
      line.querySelector(".line-expiration").value = "";
      updateLine(line);
    }
    updateTotal();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const errorBox = root.querySelector("#purchase-error");
    errorBox.textContent = "";
    const supplierId = form.querySelector('[name="supplier_id"]').value;
    const purchaseDate = form.querySelector('[name="purchase_date"]').value;
    const lines = [...linesRoot.querySelectorAll(".purchase-line")];
    if (!supplierId || !purchaseDate) {
      errorBox.textContent = "Pemasok dan tanggal pembelian wajib diisi.";
      return;
    }
    const items = [];
    for (const line of lines) {
      const productId = line.querySelector(".line-product").value;
      const unitId = line.querySelector(".line-unit").value;
      const quantity = line.querySelector(".line-quantity").value;
      const purchasePrice = line.querySelector(".line-price").value;
      const product = products.find((item) => item.id === productId);
      const unit = product?.product_units?.find((item) => item.id === unitId);
      const quantityMinimum = quantityInputAttributes(unit?.name || product?.unit || "pcs", { positive: true }).min;
      if (!productId || !unitId || !isQuantityValid(quantity, unit?.name || product?.unit || "pcs", { min: quantityMinimum })) {
        errorBox.textContent = "Pilih produk dan satuan, lalu masukkan jumlah yang valid pada setiap baris.";
        return;
      }
      if (!isDecimalValue(purchasePrice, 4, { min: "0" })) {
        errorBox.textContent = "Harga beli harus berupa angka nol atau lebih, maksimal 4 angka desimal.";
        return;
      }
      items.push({
        product_id: productId,
        unit_id: unitId,
        quantity,
        purchase_price: purchasePrice,
        supplier_id: supplierId,
        purchase_date: purchaseDate,
        expiration_date: line.querySelector(".line-expiration").value || null,
        batch_number: line.querySelector(".line-batch").value.trim() || null,
      });
    }

    const button = root.querySelector("#save-purchase");
    const referenceNumber = form.querySelector('[name="reference_number"]').value.trim();
    const paymentStatus = form.querySelector('[name="payment_status"]').value;
    const dueDate = form.querySelector('[name="due_date"]').value || null;
    const requestPayload = JSON.stringify([
      supplierId,
      referenceNumber,
      items,
      paymentStatus,
      dueDate,
      purchaseDate,
    ]);
    if (!pendingPurchaseRequest || pendingPurchaseRequest.payload !== requestPayload) {
      pendingPurchaseRequest = { payload: requestPayload, requestId: crypto.randomUUID() };
    }
    button.disabled = true;
    button.textContent = "Menyimpan...";
    try {
      await createPurchase({
        supplierId,
        referenceNumber,
        items,
        paymentStatus,
        dueDate,
        purchaseDate,
        requestId: pendingPurchaseRequest.requestId,
      });
      pendingPurchaseRequest = null;
      form.querySelector('[name="reference_number"]').value = "";
      for (const line of lines) {
        line.querySelector(".line-product").value = "";
        line.querySelector(".line-quantity").value = "";
        line.querySelector(".line-price").value = "";
        line.querySelector(".line-batch").value = "";
        line.querySelector(".line-expiration").value = "";
        updateLine(line);
      }
      notify("Pembelian berhasil disimpan dan stok diperbarui.");
      await loadHistory();
    } catch (error) {
      errorBox.textContent = error.message || "Gagal menyimpan pembelian.";
      notify(error.message || "Gagal menyimpan pembelian.", "error");
    } finally {
      button.disabled = false;
      button.textContent = "Simpan pembelian";
    }
  });

  initialize();
  return root;
}
