import { notify } from "../components/Notification.js";
import { recordSale } from "../services/salesService.js";
import { listProducts } from "../services/productService.js";
import { listCategories } from "../services/categoryService.js";
import { addDecimal, calculateDiscount, calculateSubtotal, compareDecimal, divideDecimal, isDecimalValue, multiplyDecimal, subtractMoney, sumMoney } from "../utils/decimal.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { formatRupiahExact } from "../utils/currency.js";
import {
  getOperationalPreferences,
  getReceiptPreferences,
  getStoreLogoUrl,
  getStorePreferences,
} from "../services/settingsService.js";
import { formatNumberId, formatQuantity } from "../utils/numberFormat.js";
import { getJakartaDate } from "../utils/reportDate.js";
import { isQuantityValid, quantityChange, quantityInputAttributes } from "../utils/quantity.js";
import {
  bindPriceInputSteppers,
  DEFAULT_PRICE_SHORTCUTS,
  priceInputMarkup,
} from "../utils/priceInput.js";

const EMPTY_IMAGE = '<span class="pos-product-image pos-product-image--empty" aria-hidden="true">TU</span>';

export function POS(profile) {
  const root = document.createElement("section");
  root.className = "pos-page";
  root.innerHTML = `
    <div class="pos-layout">
      <section class="panel pos-catalog">
        <div class="page-toolbar pos-toolbar">
          <label class="search-field">
            <span class="sr-only">Cari nama atau barcode</span>
            <input id="pos-search" type="search" autocomplete="off" placeholder="Cari nama atau barcode..." />
          </label>
          <select id="pos-category" aria-label="Filter kategori"><option value="">Semua kategori</option></select>
        </div>
        <div class="pos-product-grid" id="pos-products" aria-live="polite">
          <p class="table-message">Memuat produk...</p>
        </div>
      </section>
      <aside class="panel pos-checkout" aria-label="Keranjang dan pembayaran">
        <header class="panel__header pos-cart-heading">
          <div><span class="eyebrow">Kasir</span><h2>Keranjang</h2></div>
          <span class="badge" id="pos-cart-count">0 barang</span>
        </header>
        <div class="pos-cart-items" id="pos-cart-items">
          <p class="pos-cart-empty">Belum ada barang di keranjang.</p>
        </div>
        <div class="pos-discount">
          <label><span>Diskon</span>
            <select id="pos-discount-type">
              <option value="none">Tanpa diskon</option>
              <option value="amount">Nominal (Rp)</option>
              <option value="percent">Persentase (%)</option>
            </select>
          </label>
          <input id="pos-discount-value" type="number" min="0" step="0.0001" value="0" aria-label="Nilai diskon" disabled />
        </div>
        <dl class="pos-totals">
          <div><dt>Subtotal</dt><dd id="pos-subtotal">Rp0</dd></div>
          <div><dt>Diskon</dt><dd id="pos-discount-amount">Rp0</dd></div>
          <div class="pos-grand-total"><dt>Total</dt><dd id="pos-total">Rp0</dd></div>
        </dl>
        <div class="pos-payment">
          <label><span>Metode pembayaran *</span>
            <select id="pos-payment-method">
              <option value="cash">Tunai</option>
              <option value="transfer">Transfer</option>
              <option value="qris">QRIS</option>
              <option value="credit">Kredit / belum dibayar</option>
            </select>
          </label>
          <div id="pos-cash-fields">
            <label><span>Uang diterima (Rp) *</span>${priceInputMarkup({ id: "pos-cash-received", value: "", ariaLabel: "Uang diterima", shortcuts: DEFAULT_PRICE_SHORTCUTS })}</label>
            <div class="pos-change"><span>Kembalian</span><strong id="pos-change">—</strong></div>
          </div>
          <div id="pos-credit-fields" hidden>
            <label><span>Nama pelanggan *</span><input id="pos-credit-customer" type="text" maxlength="160" placeholder="Nama yang akan membayar" /></label>
            <label><span>Jatuh tempo (opsional)</span><input id="pos-credit-due-date" type="date" /></label>
            <small>Transaksi dicatat sebagai piutang; pembayaran nanti dicatat di Utang & Piutang.</small>
          </div>
        </div>
        <p class="pos-inline-message" id="pos-checkout-feedback" aria-live="polite"></p>
        <p class="form-error pos-error" id="pos-error" role="alert"></p>
        <button class="primary-button pos-submit" id="pos-submit" type="button" disabled>Selesaikan transaksi</button>
      </aside>
    </div>
    <section class="receipt-sheet" id="pos-receipt" hidden></section>
  `;

  const productsRoot = root.querySelector("#pos-products");
  const cartRoot = root.querySelector("#pos-cart-items");
  const errorBox = root.querySelector("#pos-error");
  const submitButton = root.querySelector("#pos-submit");
  let products = [];
  let categories = [];
  let cart = [];
  let isSubmitting = false;
  let pendingCreditRequest = null;
  let priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
  let receiptPreferences = {
    store_name: "Toko Ujang",
    receipt_paper_size: "80mm",
    receipt_show_address: true,
    receipt_show_phone: true,
  };
  let operationalPreferences = { low_stock_alert_enabled: true };

  function productUnits(product) {
    const savedUnits = [...(product.product_units || [])];
    if (savedUnits.length) {
      return savedUnits.sort((left, right) => Number(right.is_base) - Number(left.is_base));
    }
    return [{
      id: null,
      name: product.unit,
      conversion_factor: "1",
      selling_price: String(product.selling_price),
      is_base: true,
    }];
  }

  function filteredProducts() {
    const term = root.querySelector("#pos-search").value.trim().toLocaleLowerCase("id-ID");
    const categoryId = root.querySelector("#pos-category").value;
    return products.filter((product) => {
      if (!product.is_active) return false;
      const matchesTerm = !term ||
        product.name.toLocaleLowerCase("id-ID").includes(term) ||
        String(product.barcode || "").toLocaleLowerCase("id-ID").includes(term);
      return matchesTerm && (!categoryId || product.category_id === categoryId);
    });
  }

  function renderProducts() {
    const rows = filteredProducts();
    if (!rows.length) {
      productsRoot.innerHTML = `<p class="table-message">${products.length ? "Produk tidak ditemukan." : "Belum ada produk aktif."}</p>`;
      return;
    }
    productsRoot.innerHTML = rows.map((product) => {
      const baseUnit = productUnits(product)[0];
      const stock = String(product.stock);
      const minimum = String(product.minimum_stock);
      const available = compareDecimal(stock, "0", 6) > 0;
      const isLow = operationalPreferences.low_stock_alert_enabled &&
        available && compareDecimal(minimum, "0", 6) > 0 && compareDecimal(stock, minimum, 6) <= 0;
      const image = product.image_url
        ? `<img class="pos-product-image" src="${escapeHtml(product.image_url)}" alt="" loading="lazy" />`
        : EMPTY_IMAGE;
      return `<button class="pos-product-card" data-add-product="${product.id}" type="button" ${available ? "" : "disabled"}>
        ${image}
        <span class="pos-product-card__body">
          <strong>${escapeHtml(product.name)}</strong>
          <small>${escapeHtml(product.categories?.name || "Tanpa kategori")}</small>
          <span class="pos-product-card__price">${formatRupiahExact(baseUnit.selling_price)} <small>/ ${escapeHtml(baseUnit.name)}</small></span>
          <span class="pos-product-card__stock ${!available ? "is-out" : isLow ? "is-low" : ""}">
            ${!available ? "Stok habis" : isLow ? "Stok menipis" : "Stok"} · ${formatQuantity(stock)} ${escapeHtml(product.unit)}
          </span>
        </span>
      </button>`;
    }).join("");
  }

  function cartLineSubtotal(item) {
    if (!isQuantityValid(item.quantity, item.unitName)) {
      throw new Error(`Jumlah ${item.product.name} tidak valid.`);
    }
    return calculateSubtotal(item.quantity, item.unitPrice);
  }

  function validateCartStock() {
    const quantitiesByProduct = new Map();
    for (const item of cart) {
      if (!isQuantityValid(item.quantity, item.unitName)) {
        return `Jumlah ${item.product.name} tidak valid.`;
      }
      const baseQuantity = multiplyDecimal(item.quantity, item.conversionFactor, 6, 6, 6);
      const accumulated = quantitiesByProduct.get(item.product.id) || {
        quantity: "0",
        product: item.product,
      };
      accumulated.quantity = addDecimal(accumulated.quantity, baseQuantity, 6);
      quantitiesByProduct.set(item.product.id, accumulated);
    }

    for (const { quantity, product } of quantitiesByProduct.values()) {
      if (compareDecimal(quantity, String(product.stock), 6) > 0) {
        return `Stok ${product.name} tidak mencukupi untuk jumlah di keranjang.`;
      }
    }
    return null;
  }

  function checkoutValues() {
    const stockError = validateCartStock();
    if (stockError) throw new Error(stockError);
    const subtotal = sumMoney(cart.map(cartLineSubtotal));
    const discountType = root.querySelector("#pos-discount-type").value;
    const rawDiscount = root.querySelector("#pos-discount-value").value;
    const discountValue = discountType === "none" ? "0" : rawDiscount;
    if (!isDecimalValue(discountValue, 4, { min: "0" })) {
      throw new Error("Masukkan nilai diskon yang valid.");
    }
    const discountAmount = calculateDiscount(subtotal, discountType, discountValue);
    const total = subtractMoney(subtotal, discountAmount);
    return { subtotal, discountType, discountValue, discountAmount, total };
  }

  function renderCart() {
    if (!cart.length) {
      cartRoot.innerHTML = '<p class="pos-cart-empty">Belum ada barang di keranjang.</p>';
    } else {
      cartRoot.innerHTML = cart.map((item) => {
        const units = productUnits(item.product);
        const options = units.map((unit) => `
          <option value="${escapeHtml(unit.id || "")}" ${unit.id === item.unitId ? "selected" : ""}>
            ${escapeHtml(unit.name)} (${formatQuantity(unit.conversion_factor)} ${escapeHtml(item.product.unit)})
          </option>
        `).join("");
        let lineTotal = "—";
        try {
          lineTotal = formatRupiahExact(cartLineSubtotal(item));
        } catch {
          lineTotal = "Periksa jumlah";
        }
        let availableInUnit = "—";
        try {
          availableInUnit = formatQuantity(divideDecimal(String(item.product.stock), item.conversionFactor, 6));
        } catch {
          availableInUnit = "—";
        }
        const quantityIsValid = isQuantityValid(item.quantity, item.unitName);
        const quantityAttributes = quantityInputAttributes(item.unitName, { positive: true });
        const quantityAfterDecrement = quantityIsValid
          ? quantityChange(item.quantity, item.unitName, -1)
          : null;
        const canDecrement = quantityAfterDecrement !== null &&
          compareDecimal(quantityAfterDecrement, quantityAttributes.min, 6) >= 0 &&
          compareDecimal(quantityAfterDecrement, item.quantity, 6) < 0;
        return `<article class="pos-cart-line" data-cart-line="${item.lineId}">
          <div class="pos-cart-line__heading">
            <strong>${escapeHtml(item.product.name)}</strong>
            <button class="text-button row-action--danger pos-remove-line" type="button" aria-label="Hapus ${escapeHtml(item.product.name)} dari keranjang">Hapus</button>
          </div>
          <div class="pos-cart-line__details">
            <label><span>Satuan</span><select class="pos-line-unit">${options}</select></label>
            <div class="pos-quantity-control">
              <button class="secondary-button pos-quantity-step" data-direction="-1" type="button" aria-label="Kurangi jumlah" ${!canDecrement ? "disabled" : ""}>−</button>
              <input class="pos-line-quantity" type="number" min="${quantityAttributes.min}" step="${quantityAttributes.step}" inputmode="${quantityAttributes.inputmode}" value="${escapeHtml(item.quantity)}" aria-label="Jumlah ${escapeHtml(item.product.name)}" />
              <button class="secondary-button pos-quantity-step" data-direction="1" type="button" aria-label="Tambah jumlah" ${!quantityIsValid ? "disabled" : ""}>+</button>
            </div>
          </div>
          <div class="pos-cart-line__footer">
            <span>${formatRupiahExact(item.unitPrice)} / ${escapeHtml(item.unitName)}</span>
            <span class="muted">Tersedia ${escapeHtml(availableInUnit)} ${escapeHtml(item.unitName)}</span>
            <strong>${lineTotal}</strong>
          </div>
        </article>`;
      }).join("");
    }
    root.querySelector("#pos-cart-count").textContent = `${formatNumberId(cart.length)} barang`;
    renderSummary();
  }

  function renderSummary() {
    const errorMessages = [];
    let totals = { subtotal: "0", discountAmount: "0", total: "0" };
    try {
      totals = checkoutValues();
    } catch (error) {
      errorMessages.push(error.message || "Periksa data keranjang dan diskon.");
    }
    root.querySelector("#pos-subtotal").textContent = formatRupiahExact(totals.subtotal);
    root.querySelector("#pos-discount-amount").textContent = formatRupiahExact(totals.discountAmount);
    root.querySelector("#pos-total").textContent = formatRupiahExact(totals.total);

    const method = root.querySelector("#pos-payment-method").value;
    const cashFields = root.querySelector("#pos-cash-fields");
    const creditFields = root.querySelector("#pos-credit-fields");
    cashFields.hidden = method !== "cash";
    creditFields.hidden = method !== "credit";
    let change = "—";
    if (cart.length > 0 && method === "cash" && !errorMessages.length) {
      const received = root.querySelector("#pos-cash-received").value;
      if (!received || !isDecimalValue(received, 4, { min: "0" })) {
        errorMessages.push("Masukkan uang tunai yang diterima.");
      } else if (compareDecimal(received, totals.total, 4) < 0) {
        errorMessages.push("Uang diterima kurang dari total pembayaran.");
      } else {
        change = formatRupiahExact(subtractMoney(received, totals.total));
      }
    }
    if (cart.length > 0 && method === "credit" &&
        !root.querySelector("#pos-credit-customer").value.trim()) {
      errorMessages.push("Masukkan nama pelanggan untuk transaksi kredit.");
    }
    root.querySelector("#pos-change").textContent = change;
    root.querySelector("#pos-checkout-feedback").textContent = errorMessages[0] || "";
    submitButton.disabled = isSubmitting || cart.length === 0 || errorMessages.length > 0;
  }

  function addProduct(productId) {
    const product = products.find((item) => item.id === productId);
    if (!product || !product.is_active || compareDecimal(String(product.stock), "0", 6) <= 0) return;
    const baseUnit = productUnits(product)[0];
    const existing = cart.find((item) => item.product.id === product.id && item.unitId === baseUnit.id);
    if (existing) {
      existing.quantity = addDecimal(existing.quantity, "1", 6);
    } else {
      cart.push({
        lineId: crypto.randomUUID(),
        product,
        unitId: baseUnit.id,
        unitName: baseUnit.name,
        conversionFactor: String(baseUnit.conversion_factor),
        unitPrice: String(baseUnit.selling_price),
        quantity: "1",
      });
    }
    renderCart();
  }

  async function loadCatalog() {
    productsRoot.innerHTML = '<p class="table-message">Memuat produk...</p>';
    try {
      const owner = profile?.role === "owner";
      const preferenceRequests = [
        getReceiptPreferences(),
        getOperationalPreferences(),
      ];
      if (owner) preferenceRequests.push(getStorePreferences());
      const [catalog, preferenceResults] = await Promise.all([
        Promise.all([listProducts(), listCategories()]),
        Promise.allSettled(preferenceRequests),
      ]);
      products = catalog[0];
      categories = catalog[1];

      const preferenceWarnings = [];
      if (preferenceResults[0].status === "fulfilled") {
        receiptPreferences = preferenceResults[0].value;
      } else {
        receiptPreferences = {
          store_name: "Toko Ujang",
          receipt_paper_size: "80mm",
          receipt_show_address: true,
          receipt_show_phone: true,
        };
        preferenceWarnings.push(`Pengaturan struk tidak tersedia: ${preferenceResults[0].reason?.message || "gunakan nilai bawaan."}`);
      }
      if (preferenceResults[1].status === "fulfilled") {
        operationalPreferences = preferenceResults[1].value;
      } else {
        operationalPreferences = { low_stock_alert_enabled: true };
        preferenceWarnings.push(`Pengaturan operasional tidak tersedia: ${preferenceResults[1].reason?.message || "gunakan nilai bawaan."}`);
      }
      if (owner) {
        const storePreferencesResult = preferenceResults[2];
        if (storePreferencesResult.status === "fulfilled") {
          priceShortcuts = (storePreferencesResult.value.price_shortcuts || DEFAULT_PRICE_SHORTCUTS).map(String);
        } else {
          priceShortcuts = [...DEFAULT_PRICE_SHORTCUTS];
          preferenceWarnings.push(`Shortcut harga toko tidak tersedia: ${storePreferencesResult.reason?.message || "gunakan nilai bawaan."}`);
        }
      }
      if (preferenceWarnings.length) notify(`Produk tetap dapat digunakan. ${preferenceWarnings.join(" ")}`, "error");

      const priceSelect = root.querySelector(".price-step-select");
      const currentShortcut = priceSelect.value;
      priceSelect.innerHTML = priceShortcuts.map((shortcut) =>
        `<option value="${escapeHtml(shortcut)}">${formatRupiahExact(shortcut)}</option>`).join("");
      priceSelect.value = priceShortcuts.includes(currentShortcut)
        ? currentShortcut
        : priceShortcuts.includes("500") ? "500" : priceShortcuts[0];
      const categorySelect = root.querySelector("#pos-category");
      categorySelect.innerHTML = '<option value="">Semua kategori</option>' +
        categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`).join("");
      renderProducts();
      return true;
    } catch (error) {
      productsRoot.innerHTML = `<p class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat produk.")}</p>`;
      notify(error.message || "Gagal memuat produk.", "error");
      return false;
    }
  }

  function receiptMarkup(data) {
    const timestamp = new Date(data.created_at);
    const dateText = Number.isNaN(timestamp.getTime())
      ? escapeHtml(data.created_at || "-")
      : new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(timestamp);
    const paymentLabels = { cash: "Tunai", transfer: "Transfer", qris: "QRIS", credit: "Kredit / belum dibayar" };
    const discountLabel = data.discount_type === "percent"
      ? `Diskon (${escapeHtml(formatNumberId(data.discount_value))}%)`
      : data.discount_type === "amount" ? "Diskon nominal" : "Diskon";
    const items = (data.items || []).map((item) => `
      <div class="receipt-item">
        <strong>${escapeHtml(item.product_name)}</strong>
        <div>${formatQuantity(item.quantity)} ${escapeHtml(item.unit_name)} × ${formatRupiahExact(item.unit_price)}</div>
        <div class="receipt-item__amount"><span>Subtotal</span><span>${formatRupiahExact(item.subtotal)}</span></div>
        ${compareDecimal(String(item.discount_amount), "0", 4) > 0 ? `<div class="receipt-item__amount"><span>Diskon</span><span>−${formatRupiahExact(item.discount_amount)}</span></div>` : ""}
        <div class="receipt-item__amount receipt-item__net"><span>Total barang</span><strong>${formatRupiahExact(item.total)}</strong></div>
      </div>
    `).join("");
    return `
      <div class="receipt-actions no-print">
        <button class="secondary-button" data-print="58mm" type="button">Cetak 58 mm${receiptPreferences.receipt_paper_size === "58mm" ? " · bawaan" : ""}</button>
        <button class="secondary-button" data-print="80mm" type="button">Cetak 80 mm${receiptPreferences.receipt_paper_size === "80mm" ? " · bawaan" : ""}</button>
        <button class="secondary-button" data-print="a4" type="button">Cetak A4${receiptPreferences.receipt_paper_size === "a4" ? " · bawaan" : ""}</button>
        <button class="primary-button" id="pos-new-sale" type="button">Transaksi baru</button>
      </div>
      <header class="receipt-header">
        ${receiptPreferences.store_logo_path
          ? `<img class="receipt-store-logo" src="${escapeHtml(getStoreLogoUrl(receiptPreferences.store_logo_path))}" alt="" />`
          : '<div class="brand__mark">TU</div>'}
        <h2>${escapeHtml(receiptPreferences.store_name || "Toko Ujang")}</h2>
        ${receiptPreferences.receipt_show_address && receiptPreferences.address ? `<p>${escapeHtml(receiptPreferences.address)}</p>` : ""}
        ${receiptPreferences.receipt_show_phone && receiptPreferences.phone ? `<p>${escapeHtml(receiptPreferences.phone)}</p>` : ""}
        ${receiptPreferences.receipt_header ? `<p>${escapeHtml(receiptPreferences.receipt_header)}</p>` : ""}
        <p>Struk penjualan</p>
      </header>
      <div class="receipt-meta">
        <div><span>No. transaksi</span><strong>${escapeHtml(data.reference_number || data.sale_id)}</strong></div>
        <div><span>Tanggal</span><strong>${escapeHtml(dateText)}</strong></div>
      </div>
      <div class="receipt-items">${items}</div>
      <div class="receipt-summary">
        <div><span>Subtotal</span><span>${formatRupiahExact(data.subtotal_amount)}</span></div>
        <div><span>${discountLabel}</span><span>−${formatRupiahExact(data.discount_amount)}</span></div>
        <div class="receipt-total"><strong>Total</strong><strong>${formatRupiahExact(data.total_amount)}</strong></div>
        <div><span>Pembayaran</span><span>${paymentLabels[data.payment_method] || escapeHtml(data.payment_method)}</span></div>
        ${data.payment_method === "credit" ? `<div><span>Pelanggan</span><span>${escapeHtml(data.customer_name || "—")}</span></div>${data.due_date ? `<div><span>Jatuh tempo</span><span>${escapeHtml(data.due_date)}</span></div>` : ""}` : ""}
        ${data.payment_method === "cash" ? `
          <div><span>Uang diterima</span><span>${formatRupiahExact(data.cash_received)}</span></div>
          <div><span>Kembalian</span><span>${formatRupiahExact(data.change_amount)}</span></div>
        ` : ""}
      </div>
      ${receiptPreferences.receipt_payment_info ? `<p class="receipt-payment-info">${escapeHtml(receiptPreferences.receipt_payment_info)}</p>` : ""}
      <footer class="receipt-footer"><p>${escapeHtml(receiptPreferences.receipt_footer || "Terima kasih sudah berbelanja.")}</p></footer>
    `;
  }

  function showReceipt(data) {
    const receiptRoot = root.querySelector("#pos-receipt");
    receiptRoot.hidden = false;
    receiptRoot.classList.remove("receipt-sheet--58mm", "receipt-sheet--80mm", "receipt-sheet--a4");
    receiptRoot.classList.add(`receipt-sheet--${receiptPreferences.receipt_paper_size || "80mm"}`);
    receiptRoot.innerHTML = receiptMarkup(data);
    root.querySelector(".pos-layout").hidden = true;
    receiptRoot.querySelectorAll("[data-print]").forEach((button) => {
      button.addEventListener("click", () => {
        receiptRoot.classList.remove("receipt-sheet--58mm", "receipt-sheet--80mm", "receipt-sheet--a4");
        receiptRoot.classList.add(`receipt-sheet--${button.dataset.print}`);
        window.addEventListener("afterprint", () => {
          receiptRoot.classList.remove("receipt-sheet--58mm", "receipt-sheet--80mm", "receipt-sheet--a4");
          receiptRoot.classList.add(`receipt-sheet--${receiptPreferences.receipt_paper_size || "80mm"}`);
        }, { once: true });
        window.print();
      });
    });
    receiptRoot.querySelector("#pos-new-sale").addEventListener("click", async () => {
      cart = [];
      root.querySelector("#pos-discount-type").value = "none";
      root.querySelector("#pos-discount-value").value = "0";
      root.querySelector("#pos-cash-received").value = "";
      root.querySelector("#pos-credit-customer").value = "";
      root.querySelector("#pos-credit-due-date").value = "";
      pendingCreditRequest = null;
      root.querySelector("#pos-error").textContent = "";
      receiptRoot.hidden = true;
      receiptRoot.replaceChildren();
      root.querySelector(".pos-layout").hidden = false;
      renderCart();
      await loadCatalog();
    });
  }

  root.querySelector("#pos-search").addEventListener("input", renderProducts);
  root.querySelector("#pos-category").addEventListener("change", renderProducts);
  productsRoot.addEventListener("click", (event) => {
    const card = event.target.closest("[data-add-product]");
    if (card && !card.disabled) addProduct(card.dataset.addProduct);
  });
  cartRoot.addEventListener("change", (event) => {
    const lineRoot = event.target.closest("[data-cart-line]");
    if (!lineRoot) return;
    const item = cart.find((entry) => entry.lineId === lineRoot.dataset.cartLine);
    if (!item) return;
    if (event.target.matches(".pos-line-unit")) {
      const selected = productUnits(item.product).find((unit) => String(unit.id || "") === event.target.value);
      if (selected) {
        item.unitId = selected.id;
        item.unitName = selected.name;
        item.conversionFactor = String(selected.conversion_factor);
        item.unitPrice = String(selected.selling_price);
      }
      renderCart();
    } else if (event.target.matches(".pos-line-quantity")) {
      item.quantity = event.target.value;
      renderCart();
    }
  });
  cartRoot.addEventListener("click", (event) => {
    const lineRoot = event.target.closest("[data-cart-line]");
    if (!lineRoot) return;
    const itemIndex = cart.findIndex((entry) => entry.lineId === lineRoot.dataset.cartLine);
    if (itemIndex < 0) return;
    if (event.target.closest(".pos-remove-line")) {
      cart.splice(itemIndex, 1);
      renderCart();
      return;
    }
    const stepButton = event.target.closest(".pos-quantity-step");
    if (stepButton) {
      const current = cart[itemIndex].quantity;
      const direction = stepButton.dataset.direction === "1" ? 1 : -1;
      const next = quantityChange(current, cart[itemIndex].unitName, direction);
      if (compareDecimal(next, "0", 6) > 0) cart[itemIndex].quantity = next;
      renderCart();
    }
  });

  root.querySelector("#pos-discount-type").addEventListener("change", (event) => {
    const input = root.querySelector("#pos-discount-value");
    input.disabled = event.target.value === "none";
    input.value = event.target.value === "none" ? "0" : "";
    input.max = event.target.value === "percent" ? "100" : "";
    input.step = event.target.value === "percent" ? "0.01" : "0.0001";
    renderSummary();
  });
  root.querySelector("#pos-discount-value").addEventListener("input", renderSummary);
  root.querySelector("#pos-payment-method").addEventListener("change", (event) => {
    if (event.target.value !== "cash") root.querySelector("#pos-cash-received").value = "";
    if (event.target.value !== "credit") pendingCreditRequest = null;
    renderSummary();
  });
  root.querySelector("#pos-cash-received").addEventListener("input", renderSummary);
  root.querySelector("#pos-credit-customer").addEventListener("input", renderSummary);
  bindPriceInputSteppers(root);

  submitButton.addEventListener("click", async () => {
    if (isSubmitting || !cart.length) return;
    errorBox.textContent = "";
    let totals;
    try {
      totals = checkoutValues();
    } catch (error) {
      errorBox.textContent = error.message || "Periksa keranjang dan nilai diskon.";
      return;
    }
    const paymentMethod = root.querySelector("#pos-payment-method").value;
    const cashInput = root.querySelector("#pos-cash-received").value;
    let cashReceived = null;
    if (paymentMethod === "cash") {
      if (!isDecimalValue(cashInput, 4, { min: "0" })) {
        errorBox.textContent = "Masukkan jumlah uang tunai yang valid.";
        return;
      }
      if (compareDecimal(cashInput, totals.total, 4) < 0) {
        errorBox.textContent = "Uang diterima kurang dari total pembayaran.";
        return;
      }
      cashReceived = cashInput;
    }
    const customerName = root.querySelector("#pos-credit-customer").value.trim();
    const dueDate = root.querySelector("#pos-credit-due-date").value;
    if (paymentMethod === "credit" && !customerName) {
      errorBox.textContent = "Masukkan nama pelanggan untuk transaksi kredit.";
      return;
    }
    if (paymentMethod === "credit" && dueDate && dueDate < getJakartaDate()) {
      errorBox.textContent = "Tanggal jatuh tempo tidak boleh di masa lalu.";
      return;
    }
    const saleItems = cart.map((item) => ({
      productId: item.product.id,
      unitId: item.unitId,
      quantity: item.quantity,
      expectedPrice: item.unitPrice,
    }));
    if (paymentMethod === "credit") {
      const requestPayload = JSON.stringify([
        saleItems,
        totals.discountType,
        totals.discountValue,
        customerName,
        dueDate,
      ]);
      if (!pendingCreditRequest || pendingCreditRequest.payload !== requestPayload) {
        pendingCreditRequest = { payload: requestPayload, requestId: crypto.randomUUID() };
      }
    }

    isSubmitting = true;
    submitButton.disabled = true;
    submitButton.textContent = "Memproses...";
    try {
      const result = await recordSale({
        items: saleItems,
        paymentMethod,
        discountType: totals.discountType,
        discountValue: totals.discountValue,
        cashReceived,
        customerName,
        dueDate,
        requestId: pendingCreditRequest?.requestId || null,
      });
      if (!result?.sale_id || !Array.isArray(result.items)) {
        cart = [];
        pendingCreditRequest = null;
        errorBox.textContent = "Transaksi sudah tersimpan, tetapi struk tidak terbaca. Jangan ulangi; minta Owner memeriksa transaksi.";
        notify(errorBox.textContent, "error");
        await loadCatalog();
        return;
      }
      cart = [];
      pendingCreditRequest = null;
      root.querySelector("#pos-error").textContent = "";
      showReceipt(result);
      notify("Transaksi berhasil disimpan.");
      await loadCatalog();
    } catch (error) {
      errorBox.textContent = error.message || "Transaksi gagal. Keranjang tetap tersimpan.";
      notify(error.message || "Transaksi gagal. Keranjang tetap tersimpan.", "error");
    } finally {
      isSubmitting = false;
      submitButton.textContent = "Selesaikan transaksi";
      renderSummary();
    }
  });

  renderCart();
  loadCatalog();
  return root;
}
