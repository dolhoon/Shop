import { Modal } from "../components/Modal.js";
import { notify } from "../components/Notification.js";
import { listSupplierPurchases, listSuppliers, createSupplier, updateSupplier } from "../services/supplierService.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { formatRupiah } from "../utils/currency.js";
import { sumMoney } from "../utils/decimal.js";
import { formatNumberId, formatQuantity } from "../utils/numberFormat.js";

export function Suppliers() {
  const root = document.createElement("section");
  root.innerHTML = `
    <div class="page-toolbar">
      <label class="search-field">
        <span class="sr-only">Cari pemasok</span>
        <input id="supplier-search" type="search" placeholder="Cari nama atau nomor telepon..." />
      </label>
      <select id="supplier-status" aria-label="Filter status pemasok">
        <option value="active">Pemasok aktif</option>
        <option value="all">Semua pemasok</option>
      </select>
      <button class="primary-button toolbar-button" id="add-supplier" type="button">Tambah pemasok</button>
    </div>
    <section class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Nama pemasok</th><th>Telepon</th><th>Alamat</th><th>Status</th><th>Aksi</th></tr></thead>
          <tbody id="suppliers-body"><tr><td colspan="5" class="table-message">Memuat pemasok...</td></tr></tbody>
        </table>
      </div>
    </section>
    <section class="panel supplier-detail" id="supplier-detail" hidden></section>
  `;

  const body = root.querySelector("#suppliers-body");
  const detail = root.querySelector("#supplier-detail");
  const modal = new Modal();
  let suppliers = [];
  let selectedSupplier = null;
  let historyRequest = 0;

  function filteredSuppliers() {
    const term = root.querySelector("#supplier-search").value.trim().toLocaleLowerCase("id-ID");
    const showAll = root.querySelector("#supplier-status").value === "all";
    return suppliers.filter((supplier) => {
      const matchesTerm = !term ||
        supplier.name.toLocaleLowerCase("id-ID").includes(term) ||
        (supplier.phone || "").toLocaleLowerCase("id-ID").includes(term);
      return matchesTerm && (showAll || supplier.is_active);
    });
  }

  function renderRows() {
    const rows = filteredSuppliers();
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="5" class="table-message">${suppliers.length ? "Pemasok tidak ditemukan." : "Belum ada pemasok."}</td></tr>`;
      return;
    }
    body.innerHTML = rows.map((supplier) => `
      <tr>
        <td><strong>${escapeHtml(supplier.name)}</strong></td>
        <td>${escapeHtml(supplier.phone || "-")}</td>
        <td>${escapeHtml(supplier.address || "-")}</td>
        <td><span class="badge ${supplier.is_active ? "badge--success" : ""}">${supplier.is_active ? "Aktif" : "Diarsipkan"}</span></td>
        <td><div class="row-actions">
          <button class="text-button row-action" data-detail="${supplier.id}" type="button">Detail</button>
          <button class="text-button row-action" data-edit="${supplier.id}" type="button">Edit</button>
          <button class="text-button row-action" data-active="${supplier.id}" data-next="${!supplier.is_active}" type="button">${supplier.is_active ? "Arsipkan" : "Aktifkan"}</button>
        </div></td>
      </tr>
    `).join("");
  }

  async function load() {
    body.innerHTML = '<tr><td colspan="5" class="table-message">Memuat pemasok...</td></tr>';
    try {
      suppliers = await listSuppliers({ includeArchived: true });
      renderRows();
    } catch (error) {
      body.innerHTML = `<tr><td colspan="5" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat pemasok.")}</td></tr>`;
      notify(error.message || "Gagal memuat pemasok.", "error");
    }
  }

  function openForm(supplier = null) {
    const editing = Boolean(supplier);
    modal.title = editing ? "Edit pemasok" : "Tambah pemasok";
    modal.open(`
      <form class="entity-form" id="supplier-form" novalidate>
        <label><span>Nama pemasok *</span><input name="name" maxlength="160" required value="${escapeHtml(supplier?.name || "")}" /></label>
        <div class="form-grid">
          <label><span>Nama kontak</span><input name="contact_person" maxlength="160" value="${escapeHtml(supplier?.contact_person || "")}" /></label>
          <label><span>Nomor telepon</span><input name="phone" maxlength="40" value="${escapeHtml(supplier?.phone || "")}" /></label>
        </div>
        <label><span>Alamat</span><textarea name="address" rows="2" maxlength="1000">${escapeHtml(supplier?.address || "")}</textarea></label>
        <label><span>Catatan</span><textarea name="notes" rows="2" maxlength="1000">${escapeHtml(supplier?.notes || "")}</textarea></label>
        <p class="form-error" id="supplier-error" role="alert"></p>
        <div class="form-actions">
          <button class="secondary-button modal-cancel" type="button">Batal</button>
          <button class="primary-button" type="submit">${editing ? "Simpan perubahan" : "Tambah pemasok"}</button>
        </div>
      </form>
    `);
    const form = document.querySelector("#supplier-form");
    const errorBox = form.querySelector("#supplier-error");
    form.querySelector(".modal-cancel").addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const changes = {
        name: String(data.get("name") || "").trim(),
        contact_person: String(data.get("contact_person") || "").trim(),
        phone: String(data.get("phone") || "").trim(),
        address: String(data.get("address") || "").trim(),
        notes: String(data.get("notes") || "").trim(),
      };
      if (!changes.name) {
        errorBox.textContent = "Nama pemasok wajib diisi.";
        return;
      }
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      button.textContent = "Menyimpan...";
      try {
        if (editing) await updateSupplier(supplier.id, changes);
        else await createSupplier(changes);
        modal.close();
        await load();
        notify(editing ? "Perubahan pemasok tersimpan." : "Pemasok berhasil ditambahkan.");
      } catch (error) {
        errorBox.textContent = error.message || "Gagal menyimpan pemasok.";
      } finally {
        button.disabled = false;
        button.textContent = editing ? "Simpan perubahan" : "Tambah pemasok";
      }
    });
  }

  async function showHistory(supplier) {
    selectedSupplier = supplier;
    const requestId = ++historyRequest;
    detail.hidden = false;
    detail.innerHTML = `
      <header class="panel__header">
        <div><span class="eyebrow">Riwayat pembelian</span><h2>${escapeHtml(supplier.name)}</h2></div>
        <button class="secondary-button" id="close-supplier-detail" type="button">Tutup</button>
      </header>
      <dl class="supplier-info">
        <div><dt>Kontak</dt><dd>${escapeHtml(supplier.contact_person || "-")}</dd></div>
        <div><dt>Telepon</dt><dd>${escapeHtml(supplier.phone || "-")}</dd></div>
        <div><dt>Alamat</dt><dd>${escapeHtml(supplier.address || "-")}</dd></div>
        <div><dt>Catatan</dt><dd>${escapeHtml(supplier.notes || "-")}</dd></div>
      </dl>
      <div class="page-toolbar period-filter">
        <label><span>Dari</span><input id="history-start" type="date" /></label>
        <label><span>Sampai</span><input id="history-end" type="date" /></label>
        <button class="secondary-button" id="filter-history" type="button">Tampilkan</button>
      </div>
      <div class="supplier-summary"><span id="purchase-period-count">Memuat...</span><strong id="purchase-period-total">—</strong></div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th>Tanggal</th><th>Referensi</th><th>Barang</th><th>Total</th></tr></thead>
        <tbody id="supplier-history-body"><tr><td colspan="4" class="table-message">Memuat riwayat...</td></tr></tbody>
      </table></div>
    `;
    detail.querySelector("#close-supplier-detail").addEventListener("click", () => {
      selectedSupplier = null;
      detail.hidden = true;
    });

    const loadHistory = async () => {
      const historyBody = detail.querySelector("#supplier-history-body");
      historyBody.innerHTML = '<tr><td colspan="4" class="table-message">Memuat riwayat...</td></tr>';
      try {
        const purchases = await listSupplierPurchases(
          supplier.id,
          detail.querySelector("#history-start").value,
          detail.querySelector("#history-end").value,
        );
        if (requestId !== historyRequest || selectedSupplier?.id !== supplier.id) return;
        detail.querySelector("#purchase-period-count").textContent = `${formatNumberId(purchases.length)} transaksi`;
        detail.querySelector("#purchase-period-total").textContent = formatRupiah(sumMoney(purchases.map((item) => item.total_amount)));
        if (!purchases.length) {
          historyBody.innerHTML = '<tr><td colspan="4" class="table-message">Belum ada pembelian pada periode ini.</td></tr>';
          return;
        }
        historyBody.innerHTML = purchases.map((purchase) => {
          const itemNames = purchase.purchase_items
            .map((item) => `${item.products?.name || "Produk"} (${formatQuantity(item.transaction_quantity)} ${item.unit_name_snapshot})`)
            .join(", ");
          return `<tr>
            <td>${escapeHtml(purchase.purchase_date)}</td>
            <td>${escapeHtml(purchase.reference_number || "-")}</td>
            <td>${escapeHtml(itemNames || "-")}</td>
            <td>${formatRupiah(purchase.total_amount)}</td>
          </tr>`;
        }).join("");
      } catch (error) {
        historyBody.innerHTML = `<tr><td colspan="4" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat riwayat pembelian.")}</td></tr>`;
        notify(error.message || "Gagal memuat riwayat pembelian.", "error");
      }
    };

    detail.querySelector("#filter-history").addEventListener("click", loadHistory);
    await loadHistory();
  }

  root.querySelector("#add-supplier").addEventListener("click", () => openForm());
  root.querySelector("#supplier-search").addEventListener("input", renderRows);
  root.querySelector("#supplier-status").addEventListener("change", renderRows);
  body.addEventListener("click", async (event) => {
    const target = event.target;
    const detailButton = target.closest("[data-detail]");
    if (detailButton) {
      const supplier = suppliers.find((item) => item.id === detailButton.dataset.detail);
      if (supplier) await showHistory(supplier);
      return;
    }
    const editButton = target.closest("[data-edit]");
    if (editButton) {
      const supplier = suppliers.find((item) => item.id === editButton.dataset.edit);
      if (supplier) openForm(supplier);
      return;
    }
    const activeButton = target.closest("[data-active]");
    if (!activeButton) return;
    const isActive = activeButton.dataset.next === "true";
    const supplier = suppliers.find((item) => item.id === activeButton.dataset.active);
    if (!supplier || (!isActive && !window.confirm(`Arsipkan pemasok "${supplier.name}"? Riwayat pembelian tetap tersimpan.`))) return;
    activeButton.disabled = true;
    try {
      await updateSupplier(supplier.id, { is_active: isActive });
      await load();
      notify(isActive ? "Pemasok diaktifkan." : "Pemasok diarsipkan.");
      if (selectedSupplier?.id === supplier.id) await showHistory({ ...supplier, is_active: isActive });
    } catch (error) {
      notify(error.message || "Gagal memperbarui pemasok.", "error");
      activeButton.disabled = false;
    }
  });

  load();
  return root;
}
