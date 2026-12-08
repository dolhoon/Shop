import {
  createProduct,
  getProfitDefaults,
  listProductCosts,
  listProducts,
  saveProductPricing,
  setProductActive,
  updateProduct,
  updateProfitDefaults,
  uploadProductImage,
} from "../services/productService.js";
import { listCategories } from "../services/categoryService.js";
import { Modal } from "../components/Modal.js";
import { notify } from "../components/Notification.js";
import { formatRupiah } from "../utils/currency.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { isOwner } from "../utils/permissions.js";
import { getStorePreferences } from "../services/settingsService.js";
import { formatNumberId, formatPercent, formatQuantity } from "../utils/numberFormat.js";
import { isQuantityValid, quantityInputAttributes } from "../utils/quantity.js";
import {
  bindPriceInputSteppers,
  DEFAULT_PRICE_SHORTCUTS,
  priceInputMarkup,
} from "../utils/priceInput.js";
import {
  calculatePriceMetrics,
  calculateRecommendedPrice,
  isDecimalValue,
} from "../utils/decimal.js";

const PAGE_SIZE = 10;

export function Products(profile) {
  const owner = isOwner(profile);
  const root = document.createElement("section");
  root.innerHTML = `
    <div class="page-toolbar">
      <label class="search-field">
        <span class="sr-only">Cari nama atau barcode</span>
        <input id="product-search" type="search" placeholder="Cari nama atau barcode..." />
      </label>
      <select id="category-filter" aria-label="Filter kategori">
        <option value="">Semua kategori</option>
      </select>
      <select id="status-filter" aria-label="Filter status">
        <option value="active">Produk aktif</option>
        ${owner ? '<option value="archived">Produk arsip</option><option value="all">Semua status</option>' : ""}
      </select>
      ${owner ? '<button class="secondary-button toolbar-button" id="profit-defaults" type="button">Target harga</button>' : ""}
      <button class="primary-button toolbar-button" id="add-product" type="button">Tambah produk</button>
    </div>
    <section class="panel">
      <div class="table-wrap">
        <table class="data-table product-table">
          <thead><tr>
            <th>Produk</th><th>Barcode</th><th>Kategori</th>
            <th>Harga dasar</th><th>Stok</th><th>Status</th><th>Aksi</th>
          </tr></thead>
          <tbody id="products-body"><tr><td colspan="7" class="table-message">Memuat produk...</td></tr></tbody>
        </table>
      </div>
      <footer class="pagination">
        <span id="product-count" class="muted"></span>
        <div>
          <button class="secondary-button" id="previous-page" type="button">Sebelumnya</button>
          <span id="page-label"></span>
          <button class="secondary-button" id="next-page" type="button">Berikutnya</button>
        </div>
      </footer>
    </section>
  `;

  const body = root.querySelector("#products-body");
  const search = root.querySelector("#product-search");
  const categoryFilter = root.querySelector("#category-filter");
  const statusFilter = root.querySelector("#status-filter");
  let products = [];
  let categories = [];
  let profitDefaults = { method: "markup", rate: "20" };
  let minimumStockDefault = "0";
  let priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
  let page = 1;
  const modal = new Modal();

  function filteredProducts() {
    const term = search.value.trim().toLocaleLowerCase("id-ID");
    const selectedCategory = categoryFilter.value;
    const selectedStatus = statusFilter.value;
    return products.filter((product) => {
      const matchesTerm =
        !term ||
        product.name.toLocaleLowerCase("id-ID").includes(term) ||
        (product.barcode || "").toLocaleLowerCase("id-ID").includes(term);
      const matchesCategory = !selectedCategory || product.category_id === selectedCategory;
      const matchesStatus =
        selectedStatus === "all" ||
        (selectedStatus === "active" ? product.is_active : !product.is_active);
      return matchesTerm && matchesCategory && matchesStatus;
    });
  }

  function renderRows() {
    const filtered = filteredProducts();
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    page = Math.min(page, pageCount);
    const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    if (!visible.length) {
      body.innerHTML = `<tr><td colspan="7" class="table-message">${products.length ? "Produk tidak ditemukan." : "Belum ada produk."}</td></tr>`;
    } else {
      body.innerHTML = visible.map((product) => {
        const image = product.image_url
          ? `<img class="product-thumb" src="${escapeHtml(product.image_url)}" alt="" loading="lazy" />`
          : '<span class="product-thumb product-thumb--empty" aria-hidden="true">TU</span>';
        const action = owner
          ? `<button class="text-button row-action" data-pricing="${product.id}" type="button">Satuan & harga</button>
             <button class="text-button row-action" data-edit="${product.id}" type="button">Edit</button>
             <button class="text-button row-action" data-active="${product.id}" data-next="${!product.is_active}" type="button">${product.is_active ? "Arsipkan" : "Aktifkan"}</button>`
          : `<button class="text-button row-action" data-edit="${product.id}" type="button">Edit</button>`;
        return `<tr>
          <td><div class="product-identity">${image}<span><strong>${escapeHtml(product.name)}</strong><small>${escapeHtml(product.unit)}</small></span></div></td>
          <td>${escapeHtml(product.barcode || "-")}</td>
          <td>${escapeHtml(product.categories?.name || "Tanpa kategori")}</td>
          <td>${formatRupiah(product.selling_price)}<small class="table-subtext">per ${escapeHtml(product.unit)}</small></td>
          <td>${formatQuantity(product.stock)} ${escapeHtml(product.unit)}</td>
          <td><span class="badge ${product.is_active ? "badge--success" : ""}">${product.is_active ? "Aktif" : "Diarsipkan"}</span></td>
          <td><div class="row-actions">${action}</div></td>
        </tr>`;
      }).join("");
    }

    root.querySelector("#product-count").textContent = `${formatNumberId(filtered.length)} produk`;
    root.querySelector("#page-label").textContent = `${formatNumberId(page)} / ${formatNumberId(pageCount)}`;
    root.querySelector("#previous-page").disabled = page <= 1;
    root.querySelector("#next-page").disabled = page >= pageCount;
  }

  function fillCategoryFilter() {
    const currentValue = categoryFilter.value;
    categoryFilter.innerHTML = '<option value="">Semua kategori</option>' +
      categories.map((category) => `<option value="${category.id}">${escapeHtml(category.name)}</option>`).join("");
    categoryFilter.value = currentValue;
  }

  function openProductForm(product = null) {
    const editing = Boolean(product);
    const categorySelect = `
      <option value="">Tanpa kategori</option>
      ${categories.map((category) => `<option value="${category.id}" ${product?.category_id === category.id ? "selected" : ""}>${escapeHtml(category.name)}</option>`).join("")}
    `;
    modal.title = editing ? "Edit produk" : "Tambah produk";
    modal.open(`
      <form class="entity-form" id="product-form" novalidate>
        <label><span>Nama produk *</span><input name="name" maxlength="160" required value="${escapeHtml(product?.name || "")}" /></label>
        <div class="form-grid">
          <label><span>Barcode</span><input name="barcode" maxlength="100" value="${escapeHtml(product?.barcode || "")}" /></label>
          <label><span>Kategori</span><select name="category_id">${categorySelect}</select></label>
          ${editing
            ? `<div class="form-note"><strong>Satuan dasar:</strong> ${escapeHtml(product.unit)}${owner ? " · Ubah melalui Satuan & harga." : ""}</div>`
            : '<label><span>Satuan dasar *</span><input name="unit" maxlength="30" required value="pcs" /></label>'}
          <label><span>Stok minimum</span><input name="minimum_stock" type="number" min="0" step="${quantityInputAttributes(product?.unit || "pcs").step}" inputmode="${quantityInputAttributes(product?.unit || "pcs").inputmode}" value="${escapeHtml(product?.minimum_stock ?? minimumStockDefault)}" /></label>
          ${owner ? `
            ${!editing ? `            <label><span>Harga jual dasar (Rp)</span>${priceInputMarkup({ name: "selling_price", value: "0", ariaLabel: "Harga jual dasar", shortcuts: priceShortcuts })}<small>Harga yang dibayar pelanggan untuk satu satuan dasar.</small></label><label><span>Harga modal awal (Rp)</span>${priceInputMarkup({ name: "purchase_price", value: "0", ariaLabel: "Harga modal awal", shortcuts: priceShortcuts })}<small>Harga saat toko membeli barang; modal berikutnya dicatat lewat pembelian.</small></label>` : ""}
          ` : ""}
        </div>
        <label><span>Deskripsi</span><textarea name="description" rows="3" maxlength="1000">${escapeHtml(product?.description || "")}</textarea></label>
        <label><span>Gambar produk</span><input name="image" type="file" accept="image/jpeg,image/png,image/webp" /><small>JPEG, PNG, atau WebP. Maksimal 5 MB.</small></label>
        <p class="form-error" id="product-form-error" role="alert"></p>
        <div class="form-actions">
          <button class="secondary-button modal-cancel" type="button">Batal</button>
          <button class="primary-button" type="submit">${editing ? "Simpan perubahan" : "Tambah produk"}</button>
        </div>
      </form>
    `);

    const form = document.querySelector("#product-form");
    const formError = form.querySelector("#product-form-error");
    const minimumStockInput = form.querySelector('[name="minimum_stock"]');
    const unitInput = form.querySelector('[name="unit"]');
    const updateMinimumStockStep = () => {
      const attributes = quantityInputAttributes(editing ? product.unit : unitInput?.value || "pcs");
      minimumStockInput.step = attributes.step;
      minimumStockInput.inputMode = attributes.inputmode;
    };
    unitInput?.addEventListener("input", updateMinimumStockStep);
    updateMinimumStockStep();
    bindPriceInputSteppers(form);
    form.querySelector(".modal-cancel").addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      formError.textContent = "";
      const data = new FormData(form);
      const name = String(data.get("name") || "").trim();
      const unit = editing ? product.unit : String(data.get("unit") || "").trim();
      const minimumStock = String(data.get("minimum_stock") || "0");
      const sellingPrice = owner && !editing ? String(data.get("selling_price") || "0") : undefined;
      const purchasePrice = owner && !editing ? String(data.get("purchase_price") || "0") : undefined;
      const imageFile = data.get("image");

      if (!name || !unit) {
        formError.textContent = "Nama produk dan satuan wajib diisi.";
        return;
      }
      if (!isQuantityValid(minimumStock, unit, { min: "0" })) {
        formError.textContent = "Stok minimum tidak sesuai dengan satuan atau jumlah angka di belakang koma.";
        return;
      }
      if (owner && !editing && !isDecimalValue(sellingPrice, 4, { min: "0" })) {
        formError.textContent = "Harga jual harus berupa angka nol atau lebih.";
        return;
      }
      if (owner && !editing && !isDecimalValue(purchasePrice, 4, { min: "0" })) {
        formError.textContent = "Harga pokok harus berupa angka nol atau lebih.";
        return;
      }
      if (imageFile instanceof File && imageFile.size > 0) {
        const supportedTypes = ["image/jpeg", "image/png", "image/webp"];
        if (!supportedTypes.includes(imageFile.type)) {
          formError.textContent = "Format gambar harus JPEG, PNG, atau WebP.";
          return;
        }
        if (imageFile.size > 5 * 1024 * 1024) {
          formError.textContent = "Ukuran gambar maksimal 5 MB.";
          return;
        }
      }

      const saveButton = form.querySelector('[type="submit"]');
      saveButton.disabled = true;
      saveButton.textContent = "Menyimpan...";
      try {
        const changes = {
          name,
          barcode: String(data.get("barcode") || "").trim() || null,
          category_id: String(data.get("category_id") || "") || null,
          minimum_stock: minimumStock,
          description: String(data.get("description") || "").trim(),
        };
        if (!editing) {
          changes.unit = unit;
          if (owner) changes.selling_price = sellingPrice;
        }

        let saved;
        if (editing) {
          saved = await updateProduct(product.id, changes);
        } else {
          if (owner) changes.purchase_price = purchasePrice;
          saved = await createProduct(changes);
        }

        let imageUploadError = null;
        if (imageFile instanceof File && imageFile.size > 0) {
          try {
            await uploadProductImage(saved.id, imageFile);
          } catch (error) {
            imageUploadError = error;
          }
        }

        modal.close();
        await load();
        if (imageUploadError) {
          notify(
            `${editing ? "Perubahan produk tersimpan" : "Produk berhasil ditambahkan"}, tetapi gambar gagal diunggah: ${imageUploadError.message}`,
            "error",
          );
        } else {
          notify(editing ? "Perubahan produk tersimpan." : "Produk berhasil ditambahkan.");
        }
      } catch (error) {
        formError.textContent = error.message || "Gagal menyimpan produk.";
        if (error.message?.includes("duplicate key")) {
          formError.textContent = "Barcode tersebut sudah digunakan produk lain.";
        }
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = editing ? "Simpan perubahan" : "Tambah produk";
      }
    });
  }

  function renderUnitRows(units) {
    return units.map((unit) => `
      <div class="unit-editor-row" data-unit-row>
        <label><span>Nama satuan</span><input class="unit-name-input" maxlength="30" value="${escapeHtml(unit.name || "")}" /></label>
        <label><span>Isi per satuan</span><input class="unit-factor-input" type="number" min="0.000001" step="0.000001" value="${escapeHtml(unit.conversion_factor ?? "")}" /><small>Contoh: 1 dus berisi 24 pcs.</small></label>
        <label><span>Harga jual (Rp)</span>${priceInputMarkup({ className: "unit-price-input", value: unit.selling_price ?? 0, ariaLabel: `Harga jual ${unit.name || "satuan"}`, shortcuts: priceShortcuts })}</label>
        <div class="unit-price-hint">
          <span class="unit-recommendation muted"></span>
          <span class="unit-cost-warning" role="status"></span>
          <button class="text-button use-recommended-price" type="button">Pakai saran</button>
        </div>
        <button class="text-button row-action--danger remove-unit" type="button" aria-label="Hapus satuan">Hapus</button>
      </div>
    `).join("");
  }

  function openPricingForm(product) {
    const storedUnits = product.product_units || [];
    const base = storedUnits.find((unit) => unit.is_base) || {
      name: product.unit,
      conversion_factor: "1",
      selling_price: product.selling_price,
      is_base: true,
    };
    const variants = storedUnits.filter((unit) => !unit.is_base);
    const useDefault = !product.profit_method || product.target_profit_rate === null;
    modal.title = "Satuan & harga produk";
    modal.open(`
      <form class="entity-form pricing-form" id="pricing-form" novalidate>
        <div class="form-grid">
          <label><span>Satuan dasar *</span><input id="base-unit-name" maxlength="30" required value="${escapeHtml(base.name)}" /></label>
          <label><span>Harga jual satuan dasar (Rp) *</span>${priceInputMarkup({ id: "base-unit-price", className: "unit-price-input", value: base.selling_price, ariaLabel: "Harga jual satuan dasar", shortcuts: priceShortcuts })}</label>
        </div>
        <div class="unit-base-hint">
          <span class="unit-recommendation muted"></span>
          <span class="unit-cost-warning" role="status"></span>
          <button class="text-button use-base-recommendation" type="button">Pakai saran</button>
        </div>
        <label class="checkbox-label"><input name="use_default_target" type="checkbox" ${useDefault ? "checked" : ""} /><span>Gunakan target keuntungan default (${escapeHtml(profitDefaults.method)} ${escapeHtml(profitDefaults.rate)}%)</span></label>
        <div class="form-grid pricing-target-fields">
          <label><span>Metode rekomendasi</span><select name="profit_method">
            <option value="markup" ${(product.profit_method || profitDefaults.method) === "markup" ? "selected" : ""}>Markup</option>
            <option value="margin" ${(product.profit_method || profitDefaults.method) === "margin" ? "selected" : ""}>Margin</option>
          </select></label>
          <label><span>Target keuntungan (%)</span><input name="target_profit_rate" type="number" min="0" max="999.9999" step="0.0001" value="${escapeHtml(product.target_profit_rate ?? profitDefaults.rate)}" /></label>
        </div>
        <div class="unit-editor-heading"><div><strong>Satuan tambahan</strong><small>Masukkan isi untuk produk ini. Contoh: 1 dus = 24 pcs.</small></div><button class="secondary-button" id="add-unit" type="button">Tambah satuan</button></div>
        <div class="unit-editor-rows" id="unit-rows">${renderUnitRows(variants)}</div>
        <p class="form-note">Perubahan modal hanya memperbarui saran. Harga jual tersimpan tidak berubah sampai disimpan atau dipilih sebagai saran.</p>
        <p class="form-error" id="pricing-error" role="alert"></p>
        <div class="form-actions">
          <button class="secondary-button modal-cancel" type="button">Batal</button>
          <button class="primary-button" type="submit">Simpan satuan & harga</button>
        </div>
      </form>
    `);

    const form = document.querySelector("#pricing-form");
    form.closest(".modal").classList.add("modal--wide");
    bindPriceInputSteppers(form);
    const errorBox = form.querySelector("#pricing-error");
    const defaultCheckbox = form.querySelector('[name="use_default_target"]');

    function updateTargetControls() {
      const disabled = defaultCheckbox.checked;
      form.querySelector('[name="profit_method"]').disabled = disabled;
      form.querySelector('[name="target_profit_rate"]').disabled = disabled;
      updatePricingHints();
    }

    function updatePricingHints() {
      const method = defaultCheckbox.checked
        ? profitDefaults.method
        : form.querySelector('[name="profit_method"]').value;
      const rate = defaultCheckbox.checked
        ? String(profitDefaults.rate)
        : form.querySelector('[name="target_profit_rate"]').value;
      const cost = String(product.purchase_price ?? "0");
      const unitRows = [
        {
          row: null,
          factor: "1",
          priceInput: form.querySelector("#base-unit-price"),
          hint: form.querySelector(".unit-base-hint .unit-recommendation"),
          warning: form.querySelector(".unit-base-hint .unit-cost-warning"),
        },
        ...[...form.querySelectorAll("[data-unit-row]")].map((row) => ({
          row,
          factor: row.querySelector(".unit-factor-input").value,
          priceInput: row.querySelector(".unit-price-input"),
          hint: row.querySelector(".unit-recommendation"),
          warning: row.querySelector(".unit-cost-warning"),
        })),
      ];

      for (const unit of unitRows) {
        unit.hint.textContent = "";
        unit.warning.textContent = "";
        if (!isDecimalValue(unit.factor, 6, { min: "0.000001" }) ||
            !isDecimalValue(rate, 4, { min: "0" }) ||
            (method === "margin" && !isDecimalValue(rate, 4, { min: "0", maxExclusive: "100" }))) continue;
        try {
          const suggestion = calculateRecommendedPrice(cost, unit.factor, method, rate);
          const priceValue = unit.priceInput.value;
          let metricsText = "";
          if (isDecimalValue(priceValue, 4, { min: "0" })) {
            const metrics = calculatePriceMetrics(cost, unit.factor, priceValue);
            metricsText = ` · laba ${formatRupiah(metrics.profit)} · margin ${metrics.marginPercent === null ? "—" : formatPercent(metrics.marginPercent)}`;
            if (metrics.belowCost) unit.warning.textContent = "Harga di bawah modal";
          }
          unit.hint.textContent = `Saran ${formatRupiah(suggestion)}${metricsText}`;
        } catch {
          unit.hint.textContent = "Saran harga tidak dapat dihitung.";
        }
      }
    }

    form.querySelector(".modal-cancel").addEventListener("click", () => modal.close());
    form.querySelector("#add-unit").addEventListener("click", () => {
      form.querySelector("#unit-rows").insertAdjacentHTML(
        "beforeend",
        renderUnitRows([{ name: "", conversion_factor: "", selling_price: "0" }]),
      );
      updatePricingHints();
    });
    form.addEventListener("input", updatePricingHints);
    form.addEventListener("change", updatePricingHints);
    form.addEventListener("click", (event) => {
      const removeButton = event.target.closest(".remove-unit");
      if (removeButton) {
        removeButton.closest("[data-unit-row]").remove();
        updatePricingHints();
        return;
      }
      const useSuggested = event.target.closest(".use-recommended-price, .use-base-recommendation");
      if (useSuggested) {
        const row = useSuggested.closest("[data-unit-row]");
        const factor = row
          ? row.querySelector(".unit-factor-input").value
          : "1";
        const method = defaultCheckbox.checked ? profitDefaults.method : form.querySelector('[name="profit_method"]').value;
        const rate = defaultCheckbox.checked ? String(profitDefaults.rate) : form.querySelector('[name="target_profit_rate"]').value;
        try {
          const recommendation = calculateRecommendedPrice(String(product.purchase_price ?? "0"), factor, method, rate);
          (row ? row.querySelector(".unit-price-input") : form.querySelector("#base-unit-price")).value = recommendation;
          updatePricingHints();
        } catch (error) {
          errorBox.textContent = error.message || "Saran harga belum dapat dihitung.";
        }
      }
    });
    defaultCheckbox.addEventListener("change", updateTargetControls);
    updateTargetControls();

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.textContent = "";
      const baseUnit = form.querySelector("#base-unit-name").value.trim();
      const basePrice = form.querySelector("#base-unit-price").value;
      const rate = form.querySelector('[name="target_profit_rate"]').value;
      const method = form.querySelector('[name="profit_method"]').value;
      if (!baseUnit || !isDecimalValue(basePrice, 4, { min: "0" })) {
        errorBox.textContent = "Nama satuan dasar dan harga jual yang valid wajib diisi.";
        return;
      }
      if (!defaultCheckbox.checked &&
          (!isDecimalValue(rate, 4, { min: "0" }) ||
           (method === "margin" && !isDecimalValue(rate, 4, { min: "0", maxExclusive: "100" })))) {
        errorBox.textContent = "Target keuntungan tidak valid. Margin harus kurang dari 100%.";
        return;
      }
      const units = [{
        name: baseUnit,
        conversion_factor: "1",
        selling_price: basePrice,
        is_base: true,
      }];
      const names = new Set([baseUnit.toLocaleLowerCase("id-ID")]);
      for (const row of form.querySelectorAll("[data-unit-row]")) {
        const name = row.querySelector(".unit-name-input").value.trim();
        const factor = row.querySelector(".unit-factor-input").value;
        const price = row.querySelector(".unit-price-input").value;
        if (!name || !isDecimalValue(factor, 6, { min: "0.000001" }) ||
            !isDecimalValue(price, 4, { min: "0" })) {
          errorBox.textContent = "Lengkapi nama, faktor konversi, dan harga setiap satuan tambahan.";
          return;
        }
        if (names.has(name.toLocaleLowerCase("id-ID"))) {
          errorBox.textContent = "Nama satuan dalam satu produk harus berbeda.";
          return;
        }
        names.add(name.toLocaleLowerCase("id-ID"));
        units.push({ name, conversion_factor: factor, selling_price: price, is_base: false });
      }
      const saveButton = form.querySelector('[type="submit"]');
      saveButton.disabled = true;
      saveButton.textContent = "Menyimpan...";
      try {
        await saveProductPricing(product.id, {
          baseUnit,
          useDefaultTarget: defaultCheckbox.checked,
          method,
          rate,
          units,
        });
        modal.close();
        await load();
        notify("Satuan dan harga produk berhasil diperbarui.");
      } catch (error) {
        errorBox.textContent = error.message || "Gagal menyimpan satuan dan harga.";
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = "Simpan satuan & harga";
      }
    });
  }

  function openProfitDefaults() {
    modal.title = "Target keuntungan default";
    modal.open(`
      <form class="entity-form" id="profit-default-form" novalidate>
        <label><span>Metode</span><select name="method">
          <option value="markup" ${profitDefaults.method === "markup" ? "selected" : ""}>Markup</option>
          <option value="margin" ${profitDefaults.method === "margin" ? "selected" : ""}>Margin</option>
        </select></label>
        <label><span>Target (%)</span><input name="rate" type="number" min="0" step="0.0001" value="${escapeHtml(profitDefaults.rate)}" /></label>
        <p class="form-note">Perubahan target hanya memengaruhi rekomendasi, bukan harga jual yang tersimpan.</p>
        <p class="form-error" id="profit-default-error" role="alert"></p>
        <div class="form-actions"><button class="secondary-button modal-cancel" type="button">Batal</button><button class="primary-button" type="submit">Simpan target</button></div>
      </form>
    `);
    const form = document.querySelector("#profit-default-form");
    const errorBox = form.querySelector("#profit-default-error");
    form.querySelector(".modal-cancel").addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const method = form.querySelector('[name="method"]').value;
      const rate = form.querySelector('[name="rate"]').value;
      if (!isDecimalValue(rate, 4, { min: "0" }) ||
          (method === "margin" && !isDecimalValue(rate, 4, { min: "0", maxExclusive: "100" }))) {
        errorBox.textContent = "Target margin harus kurang dari 100% dan target tidak boleh negatif.";
        return;
      }
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      button.textContent = "Menyimpan...";
      try {
        await updateProfitDefaults(method, rate);
        profitDefaults = { method, rate };
        modal.close();
        notify("Target keuntungan default tersimpan.");
      } catch (error) {
        errorBox.textContent = error.message || "Gagal menyimpan target keuntungan.";
      } finally {
        button.disabled = false;
        button.textContent = "Simpan target";
      }
    });
  }

  async function load() {
    body.innerHTML = '<tr><td colspan="7" class="table-message">Memuat produk...</td></tr>';
    root.querySelector("#add-product").disabled = true;
    try {
      const [productRows, categoryRows] = await Promise.all([
        listProducts(),
        listCategories(),
      ]);
      if (owner) {
        const [profitResult, costsResult, preferencesResult] = await Promise.allSettled([
          getProfitDefaults(),
          listProductCosts(),
          getStorePreferences(),
        ]);
        if (profitResult.status === "rejected") throw profitResult.reason;
        if (costsResult.status === "rejected") throw costsResult.reason;

        profitDefaults = profitResult.value;
        const costs = new Map(costsResult.value.map((item) => [item.product_id, item.purchase_price]));
        if (preferencesResult.status === "fulfilled") {
          minimumStockDefault = String(preferencesResult.value.default_minimum_stock ?? "0");
          priceShortcuts = (preferencesResult.value.price_shortcuts || DEFAULT_PRICE_SHORTCUTS).map(String);
        } else {
          minimumStockDefault = "0";
          priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
          notify(
            `Preferensi toko gagal dimuat; produk tetap dapat digunakan dengan pengaturan bawaan. ${preferencesResult.reason?.message || ""}`.trim(),
            "error",
          );
        }
        products = productRows.map((product) => ({
          ...product,
          purchase_price: costs.get(product.id) ?? "0",
        }));
      } else {
        products = productRows;
      }
      categories = categoryRows;
      fillCategoryFilter();
      renderRows();
    } catch (error) {
      body.innerHTML = `<tr><td colspan="7" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat produk.")}</td></tr>`;
      notify(error.message || "Gagal memuat produk.", "error");
    } finally {
      root.querySelector("#add-product").disabled = false;
    }
  }

  root.querySelector("#add-product").addEventListener("click", () => openProductForm());
  root.querySelector("#profit-defaults")?.addEventListener("click", openProfitDefaults);
  search.addEventListener("input", () => { page = 1; renderRows(); });
  categoryFilter.addEventListener("change", () => { page = 1; renderRows(); });
  statusFilter.addEventListener("change", () => { page = 1; renderRows(); });
  root.querySelector("#previous-page").addEventListener("click", () => { page -= 1; renderRows(); });
  root.querySelector("#next-page").addEventListener("click", () => { page += 1; renderRows(); });

  body.addEventListener("click", async (event) => {
    const pricingButton = event.target.closest("[data-pricing]");
    if (pricingButton && owner) {
      const product = products.find((item) => item.id === pricingButton.dataset.pricing);
      if (product) openPricingForm(product);
      return;
    }

    const editButton = event.target.closest("[data-edit]");
    if (editButton) {
      const product = products.find((item) => item.id === editButton.dataset.edit);
      if (product) openProductForm(product);
      return;
    }

    const activeButton = event.target.closest("[data-active]");
    if (activeButton && owner) {
      const isActive = activeButton.dataset.next === "true";
      activeButton.disabled = true;
      try {
        await setProductActive(activeButton.dataset.active, isActive);
        await load();
        notify(isActive ? "Produk diaktifkan." : "Produk diarsipkan.");
      } catch (error) {
        notify(error.message || "Gagal memperbarui status produk.", "error");
        activeButton.disabled = false;
      }
    }
  });

  load();
  return root;
}
