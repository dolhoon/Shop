import { listProducts } from "../services/productService.js";
import { listInternalUsages, recordInternalUsage } from "../services/usageService.js";
import { notify } from "../components/Notification.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { formatRupiahExact } from "../utils/currency.js";
import { formatQuantity } from "../utils/numberFormat.js";
import { formatJakartaDate, getJakartaDate } from "../utils/reportDate.js";
import { multiplyDecimal, compareDecimal } from "../utils/decimal.js";
import { isQuantityValid, quantityInputAttributes } from "../utils/quantity.js";
import { isOwner } from "../utils/permissions.js";

function unitsFor(product) {
  return [...(product?.product_units || [])].sort((a, b) => Number(b.is_base) - Number(a.is_base));
}

export function Usage(profile) {
  const owner = isOwner(profile);
  const today = getJakartaDate();
  const root = document.createElement("section");
  root.className = "usage-page";
  root.innerHTML = `
    <p class="form-note">Barang dipakai sendiri tidak dicatat sebagai penjualan dan tidak menambah omzet. Stok akan berkurang dan pergerakannya tersimpan.</p>
    <section class="panel">
      <header class="panel__header"><div><span class="eyebrow">Pemakaian internal</span><h2>Catat barang dipakai</h2></div></header>
      <form class="entity-form" id="usage-form" novalidate>
        <fieldset id="usage-fields" disabled>
          <label><span>Produk *</span><select name="product_id" required><option value="">Memuat produk...</option></select></label>
          <label><span>Satuan *</span><select name="unit_id" required disabled><option value="">Pilih produk dahulu</option></select></label>
          <label><span>Jumlah *</span><input name="quantity" type="number" min="0.000001" step="1" inputmode="numeric" required /><small id="usage-stock-hint">Pilih produk untuk melihat stok tersedia.</small></label>
          <p class="form-note" id="usage-conversion" aria-live="polite"></p>
          <label><span>Tanggal dipakai *</span><input name="usage_date" type="date" value="${today}" required /></label>
          <label><span>Catatan / alasan *</span><textarea name="note" rows="2" maxlength="500" required placeholder="Contoh: gula dipakai untuk dapur"></textarea></label>
          <p class="form-error" id="usage-error" role="alert"></p>
          <button class="primary-button" id="usage-save" type="submit">Simpan pemakaian</button>
        </fieldset>
      </form>
    </section>
    <section class="panel">
      <header class="panel__header"><div><span class="eyebrow">Riwayat</span><h2>Pemakaian barang</h2></div></header>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Tanggal</th><th>Produk</th><th>Jumlah</th><th>Dicatat oleh</th><th>Catatan</th>${owner ? "<th>Nilai modal</th>" : ""}</tr></thead><tbody id="usage-rows"><tr><td class="table-message" colspan="${owner ? 6 : 5}">Memuat riwayat...</td></tr></tbody></table></div>
    </section>
  `;
  const form = root.querySelector("#usage-form");
  const fields = root.querySelector("#usage-fields");
  const productSelect = form.elements.product_id;
  const unitSelect = form.elements.unit_id;
  const quantityInput = form.elements.quantity;
  const saveButton = root.querySelector("#usage-save");
  let products = [];
  let submitting = false;
  let pendingUsageRequest = null;

  function selectedProduct() {
    return products.find((product) => product.id === productSelect.value);
  }

  function fillUnits() {
    const product = selectedProduct();
    const units = unitsFor(product);
    unitSelect.innerHTML = units.length
      ? units.map((unit) => `<option value="${escapeHtml(unit.id)}">${escapeHtml(unit.name)} (${formatQuantity(unit.conversion_factor)} ${escapeHtml(product.unit)})</option>`).join("")
      : '<option value="">Satuan dasar</option>';
    unitSelect.disabled = units.length <= 1;
    updateQuantityHints();
  }

  function updateQuantityHints() {
    const product = selectedProduct();
    const unit = unitsFor(product).find((item) => item.id === unitSelect.value) || unitsFor(product)[0];
    if (!product || !unit) {
      root.querySelector("#usage-stock-hint").textContent = "Pilih produk untuk melihat stok tersedia.";
      root.querySelector("#usage-conversion").textContent = "";
      return;
    }
    const stockInUnit = Number(product.stock) / Number(unit.conversion_factor);
    quantityInput.step = quantityInputAttributes(unit.name).step;
    quantityInput.inputMode = quantityInputAttributes(unit.name).inputmode;
    root.querySelector("#usage-stock-hint").textContent =
      `Stok tersedia: ${formatQuantity(product.stock)} ${product.unit} (sekitar ${formatQuantity(stockInUnit)} ${unit.name}).`;
    const quantity = quantityInput.value;
    try {
      if (quantity && isQuantityValid(quantity, unit.name, { positive: true })) {
        root.querySelector("#usage-conversion").textContent =
          `Jumlah yang mengurangi stok: ${formatQuantity(multiplyDecimal(quantity, unit.conversion_factor, 6, 6, 6))} ${product.unit}.`;
      } else {
        root.querySelector("#usage-conversion").textContent = `1 ${unit.name} = ${formatQuantity(unit.conversion_factor)} ${product.unit}.`;
      }
    } catch {
      root.querySelector("#usage-conversion").textContent = "Periksa jumlah yang dimasukkan.";
    }
  }

  async function loadHistory() {
    const body = root.querySelector("#usage-rows");
    try {
      const entries = await listInternalUsages();
      body.innerHTML = entries.length ? entries.map((item) => `<tr>
        <td data-label="Tanggal">${escapeHtml(formatJakartaDate(item.usage_date))}</td>
        <td data-label="Produk"><strong>${escapeHtml(item.product_name)}</strong></td>
        <td data-label="Jumlah">${formatQuantity(item.quantity)} ${escapeHtml(item.unit_name)}<small class="table-subtext">${formatQuantity(item.base_quantity)} ${escapeHtml(products.find((product) => product.id === item.product_id)?.unit || "")}</small></td>
        <td data-label="Dicatat oleh">${escapeHtml(item.created_by || "Pengguna")}</td>
        <td data-label="Catatan">${escapeHtml(item.note || "—")}</td>
        ${owner ? `<td data-label="Nilai modal">${item.total_cost === null ? "—" : formatRupiahExact(item.total_cost)}</td>` : ""}
      </tr>`).join("") : `<tr><td class="table-message" colspan="${owner ? 6 : 5}">Belum ada pemakaian barang.</td></tr>`;
    } catch (error) {
      body.innerHTML = `<tr><td class="table-message table-message--error" colspan="${owner ? 6 : 5}">${escapeHtml(error.message || "Gagal memuat riwayat pemakaian.")}</td></tr>`;
    }
  }

  async function load() {
    try {
      products = await listProducts();
      products = products.filter((product) => product.is_active);
      productSelect.innerHTML = `<option value="">Pilih produk</option>${products.map((product) => `<option value="${escapeHtml(product.id)}">${escapeHtml(product.name)} — ${formatQuantity(product.stock)} ${escapeHtml(product.unit)}</option>`).join("")}`;
      fields.disabled = false;
      await loadHistory();
    } catch (error) {
      root.querySelector("#usage-error").textContent = error.message || "Gagal memuat produk.";
      notify(error.message || "Gagal memuat produk untuk pemakaian.", "error");
    }
  }

  productSelect.addEventListener("change", fillUnits);
  unitSelect.addEventListener("change", updateQuantityHints);
  quantityInput.addEventListener("input", updateQuantityHints);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    const product = selectedProduct();
    const unit = unitsFor(product).find((item) => item.id === unitSelect.value) || unitsFor(product)[0];
    const quantity = quantityInput.value;
    const error = root.querySelector("#usage-error");
    error.textContent = "";
    if (!product || !unit || !isQuantityValid(quantity, unit.name, { positive: true })) {
      error.textContent = "Pilih produk dan satuan, lalu masukkan jumlah yang valid.";
      return;
    }
    try {
      const baseQuantity = multiplyDecimal(quantity, unit.conversion_factor, 6, 6, 6);
      if (compareDecimal(baseQuantity, String(product.stock), 6) > 0) {
        error.textContent = "Jumlah melebihi stok yang tersedia.";
        return;
      }
    } catch (caught) {
      error.textContent = caught.message || "Jumlah tidak valid.";
      return;
    }
    const note = form.elements.note.value.trim();
    if (!note) {
      error.textContent = "Tulis catatan atau alasan pemakaian.";
      return;
    }
    submitting = true;
    saveButton.disabled = true;
    saveButton.textContent = "Menyimpan...";
    try {
      const requestPayload = JSON.stringify([
        product.id,
        unit.id,
        quantity,
        form.elements.usage_date.value,
        note,
      ]);
      if (!pendingUsageRequest || pendingUsageRequest.payload !== requestPayload) {
        pendingUsageRequest = { payload: requestPayload, requestId: crypto.randomUUID() };
      }
      await recordInternalUsage({
        productId: product.id,
        unitId: unit.id,
        quantity,
        usageDate: form.elements.usage_date.value,
        note,
        requestId: pendingUsageRequest.requestId,
      });
      pendingUsageRequest = null;
      form.reset();
      form.elements.usage_date.value = today;
      fillUnits();
      await load();
      notify("Pemakaian barang tersimpan dan stok sudah diperbarui.");
    } catch (caught) {
      error.textContent = caught.message || "Pemakaian gagal disimpan; stok tidak berubah.";
      notify(error.textContent, "error");
    } finally {
      submitting = false;
      saveButton.disabled = false;
      saveButton.textContent = "Simpan pemakaian";
    }
  });

  load();
  return root;
}
