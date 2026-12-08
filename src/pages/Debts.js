import { addDebtPayment, getDebtEntry, listDebtEntries, saveDebtEntry } from "../services/debtService.js";
import { notify } from "../components/Notification.js";
import { formatRupiahExact } from "../utils/currency.js";
import { formatJakartaDate, getJakartaDate } from "../utils/reportDate.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { compareDecimal, isDecimalValue } from "../utils/decimal.js";
import {
  bindPriceInputSteppers,
  DEFAULT_PRICE_SHORTCUTS,
  priceInputMarkup,
} from "../utils/priceInput.js";

const DIRECTIONS = { payable: "Utang toko", receivable: "Piutang toko" };
const STATUSES = { unpaid: "Belum lunas", partial: "Sebagian", paid: "Lunas" };
const SOURCES = {
  store_goods: "Barang toko",
  store_cash: "Uang toko",
  personal: "Pribadi — tidak masuk keuangan toko",
};

function isWholeRupiahAmount(value) {
  return /^\d+$/.test(value) && isDecimalValue(value, 4, { min: "1" });
}

function statusBadge(item) {
  const warning = item.overdue ? " badge--danger" : "";
  const text = item.overdue ? "Lewat jatuh tempo" : item.due_soon ? "Segera jatuh tempo" : STATUSES[item.status];
  return `<span class="badge${warning}">${text}</span>`;
}

function historySummary(event) {
  const details = event.details || {};
  if (event.action === "payment") {
    return `Pembayaran ${formatRupiahExact(details.amount)} · ${formatJakartaDate(details.payment_date)}`;
  }
  if (event.action !== "edited") return "Catatan dibuat";

  const labels = {
    direction: "Jenis",
    party_name: "Nama",
    description: "Keterangan",
    initial_amount: "Nominal",
    transaction_date: "Tanggal transaksi",
    due_date: "Jatuh tempo",
    source_kind: "Sumber",
    note: "Catatan",
  };
  const before = details.before || {};
  const after = details.after || {};
  const changes = Object.entries(labels)
    .filter(([key]) => before[key] !== after[key])
    .map(([key, label]) => {
      const oldValue = key === "initial_amount" ? formatRupiahExact(before[key])
        : key === "source_kind" ? SOURCES[before[key]] || "—"
          : before[key] || "—";
      const newValue = key === "initial_amount" ? formatRupiahExact(after[key])
        : key === "source_kind" ? SOURCES[after[key]] || "—"
          : after[key] || "—";
      return `${label}: ${escapeHtml(oldValue)} → ${escapeHtml(newValue)}`;
    });
  return changes.length ? `Diubah: ${changes.join("; ")}` : "Catatan diperbarui";
}

export function Debts() {
  const today = getJakartaDate();
  const root = document.createElement("section");
  root.className = "debt-page";
  root.innerHTML = `
    <p class="form-note">Catatan manual tidak otomatis mengubah stok atau penjualan. Pembelian kredit dan penjualan kredit dari halaman terkait sudah membuat catatan otomatis—jangan masukkan lagi agar tidak tercatat dua kali. Pilih "Pribadi" untuk transaksi yang bukan keuangan toko.</p>
    <section class="panel">
      <header class="panel__header"><div><span class="eyebrow">Catatan keuangan</span><h2 id="debt-form-title">Tambah catatan</h2></div></header>
      <form class="entity-form" id="debt-form" novalidate>
        <div class="form-grid">
          <label><span>Jenis *</span><select name="direction"><option value="payable">Utang toko — toko harus membayar</option><option value="receivable">Piutang toko — pihak lain harus membayar</option></select></label>
          <label><span>Nama orang / pemasok *</span><input name="party_name" required maxlength="160" placeholder="Contoh: Mama atau Toko Berkah" /></label>
          <label><span>Keterangan *</span><input name="description" required maxlength="240" placeholder="Contoh: Beras diambil dahulu" /></label>
          <label><span>Nominal awal (Rp) *</span>${priceInputMarkup({
            name: "initial_amount",
            ariaLabel: "Nominal awal dalam Rupiah",
            shortcuts: DEFAULT_PRICE_SHORTCUTS,
            defaultShortcut: "250",
            min: "0",
            step: "250",
            inputMode: "numeric",
            stepperLabel: "nominal",
            integerOnly: true,
            required: true,
          })}<small>Jumlah awal yang belum dibayar.</small></label>
          <label><span>Tanggal transaksi *</span><input name="transaction_date" type="date" value="${today}" required /></label>
          <label><span>Jatuh tempo</span><input name="due_date" type="date" /></label>
          <label><span>Sumber transaksi *</span><select name="source_kind">
            <option value="store_goods">Barang toko</option><option value="store_cash">Uang toko</option><option value="personal">Pribadi — tidak masuk keuangan toko</option>
          </select><small>Tidak mencatat penjualan atau mengurangi stok otomatis.</small></label>
          <label><span>Catatan</span><textarea name="note" rows="2" maxlength="500" placeholder="Keterangan tambahan, jika ada"></textarea></label>
        </div>
        <p class="form-error" id="debt-form-error" role="alert"></p>
        <div class="form-actions"><button class="secondary-button" id="debt-cancel-edit" type="button" hidden>Batal edit</button><button class="primary-button" id="debt-save" type="submit">Simpan catatan</button></div>
      </form>
    </section>
    <section class="panel">
      <header class="panel__header"><div><span class="eyebrow">Daftar</span><h2>Utang & piutang</h2></div></header>
      <div class="debt-filters">
        <input id="debt-search" type="search" placeholder="Cari nama atau keterangan" aria-label="Cari nama atau keterangan" />
        <select id="debt-direction"><option value="all">Semua jenis</option><option value="payable">Utang toko</option><option value="receivable">Piutang toko</option></select>
        <select id="debt-status"><option value="all">Semua status</option><option value="unpaid">Belum lunas</option><option value="partial">Sebagian</option><option value="paid">Lunas</option></select>
        <label><span class="sr-only">Dari tanggal</span><input id="debt-from" type="date" aria-label="Dari tanggal" /></label>
        <label><span class="sr-only">Sampai tanggal</span><input id="debt-to" type="date" aria-label="Sampai tanggal" /></label>
        <button class="secondary-button" id="debt-filter" type="button">Terapkan</button>
      </div>
      <p class="form-error" id="debt-load-error" role="alert"></p>
      <div class="table-wrap">
        <table class="data-table debt-table"><thead><tr><th>Jenis / nama</th><th>Keterangan</th><th>Nominal awal</th><th>Sisa</th><th>Status</th><th>Jatuh tempo</th><th>Aksi</th></tr></thead>
          <tbody id="debt-rows"><tr><td class="table-message" colspan="7">Memuat catatan...</td></tr></tbody></table>
      </div>
      <div id="debt-detail"></div>
    </section>
  `;
  bindPriceInputSteppers(root);

  const form = root.querySelector("#debt-form");
  const errorBox = root.querySelector("#debt-form-error");
  const saveButton = root.querySelector("#debt-save");
  let editingId = null;
  let loading = false;
  let savingPayment = false;
  let currentPaymentRequestId = null;
  let pendingDebtRequest = null;

  function resetForm() {
    editingId = null;
    form.reset();
    form.elements.transaction_date.value = today;
    root.querySelector("#debt-form-title").textContent = "Tambah catatan";
    saveButton.textContent = "Simpan catatan";
    root.querySelector("#debt-cancel-edit").hidden = true;
    errorBox.textContent = "";
  }

  async function load() {
    if (loading) return;
    loading = true;
    const body = root.querySelector("#debt-rows");
    const error = root.querySelector("#debt-load-error");
    error.textContent = "";
    body.innerHTML = '<tr><td class="table-message" colspan="7">Memuat catatan...</td></tr>';
    try {
      const entries = await listDebtEntries({
        direction: root.querySelector("#debt-direction").value,
        status: root.querySelector("#debt-status").value,
        search: root.querySelector("#debt-search").value.trim(),
        from: root.querySelector("#debt-from").value,
        to: root.querySelector("#debt-to").value,
      });
      body.innerHTML = entries.length ? entries.map((item) => `<tr>
        <td data-label="Jenis / nama"><strong>${DIRECTIONS[item.direction]}</strong><small class="table-subtext">${escapeHtml(item.party_name)}</small></td>
        <td data-label="Keterangan">${escapeHtml(item.description)}<small class="table-subtext">${SOURCES[item.source_kind]}</small></td>
        <td data-label="Nominal awal">${formatRupiahExact(item.initial_amount)}</td>
        <td data-label="Sisa"><strong>${formatRupiahExact(item.remaining_amount)}</strong></td>
        <td data-label="Status">${statusBadge(item)}</td>
        <td data-label="Jatuh tempo">${item.due_date ? escapeHtml(formatJakartaDate(item.due_date)) : "—"}</td>
        <td data-label="Aksi"><div class="row-actions"><button class="text-button" type="button" data-detail="${item.id}">Detail</button>${item.status !== "paid" ? `<button class="text-button" type="button" data-payment="${item.id}">Catat bayar</button>` : ""}<button class="text-button" type="button" data-edit="${item.id}">Edit</button></div></td>
      </tr>`).join("") : '<tr><td class="table-message" colspan="7">Belum ada catatan yang cocok.</td></tr>';
    } catch (caught) {
      body.innerHTML = '<tr><td class="table-message table-message--error" colspan="7">Catatan belum bisa dimuat.</td></tr>';
      error.textContent = caught.message || "Gagal memuat utang dan piutang.";
    } finally {
      loading = false;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.textContent = "";
    const wasEditing = Boolean(editingId);
    const data = new FormData(form);
    const amount = String(data.get("initial_amount") || "");
    if (!String(data.get("party_name") || "").trim() || !String(data.get("description") || "").trim() ||
        !isWholeRupiahAmount(amount)) {
      errorBox.textContent = "Isi nama, keterangan, dan nominal Rupiah bulat yang lebih besar dari Rp0.";
      return;
    }
    if (data.get("due_date") && data.get("due_date") < data.get("transaction_date")) {
      errorBox.textContent = "Jatuh tempo tidak boleh sebelum tanggal transaksi.";
      return;
    }
    saveButton.disabled = true;
    try {
      const debt = {
        id: editingId,
        direction: data.get("direction"),
        partyName: String(data.get("party_name")).trim(),
        description: String(data.get("description")).trim(),
        initialAmount: amount,
        transactionDate: data.get("transaction_date"),
        dueDate: data.get("due_date"),
        note: String(data.get("note") || "").trim(),
        sourceKind: data.get("source_kind"),
      };
      if (!editingId) {
        const payload = JSON.stringify(debt);
        if (!pendingDebtRequest || pendingDebtRequest.payload !== payload) {
          pendingDebtRequest = { payload, requestId: crypto.randomUUID() };
        }
        debt.requestId = pendingDebtRequest.requestId;
      }
      await saveDebtEntry({
        ...debt,
      });
      pendingDebtRequest = null;
      resetForm();
      await load();
      notify(wasEditing ? "Catatan berhasil diperbarui." : "Catatan berhasil disimpan.");
    } catch (caught) {
      errorBox.textContent = caught.message || "Gagal menyimpan catatan.";
    } finally {
      saveButton.disabled = false;
    }
  });

  root.querySelector("#debt-cancel-edit").addEventListener("click", resetForm);
  root.querySelector("#debt-filter").addEventListener("click", load);
  root.querySelector("#debt-search").addEventListener("keydown", (event) => {
    if (event.key === "Enter") load();
  });

  root.querySelector("#debt-rows").addEventListener("click", async (event) => {
    const detailButton = event.target.closest("[data-detail]");
    const editButton = event.target.closest("[data-edit]");
    const paymentButton = event.target.closest("[data-payment]");
    const id = detailButton?.dataset.detail || editButton?.dataset.edit || paymentButton?.dataset.payment;
    if (!id) return;
    try {
      const entry = await getDebtEntry(id);
      if (editButton) {
        editingId = entry.id;
        form.elements.direction.value = entry.direction;
        form.elements.party_name.value = entry.party_name;
        form.elements.description.value = entry.description;
        form.elements.initial_amount.value = entry.initial_amount;
        form.elements.transaction_date.value = entry.transaction_date;
        form.elements.due_date.value = entry.due_date || "";
        form.elements.note.value = entry.note || "";
        form.elements.source_kind.value = entry.source_kind;
        root.querySelector("#debt-form-title").textContent = "Ubah catatan";
        saveButton.textContent = "Simpan perubahan";
        root.querySelector("#debt-cancel-edit").hidden = false;
        form.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (paymentButton) {
        currentPaymentRequestId = null;
        root.querySelector("#debt-detail").innerHTML = `<form class="panel debt-payment-form entity-form" id="debt-payment-form" data-debt-id="${entry.id}" data-remaining="${escapeHtml(entry.remaining_amount)}" novalidate>
          <header class="panel__header"><div><span class="eyebrow">Pembayaran</span><h3>${escapeHtml(entry.party_name)}</h3><p class="muted">Sisa ${formatRupiahExact(entry.remaining_amount)}</p></div><button class="text-button" type="button" id="debt-close-detail">Tutup</button></header>
          <label><span>Jumlah dibayar (Rp) *</span>${priceInputMarkup({
            name: "payment_amount",
            ariaLabel: "Jumlah pembayaran dalam Rupiah",
            shortcuts: DEFAULT_PRICE_SHORTCUTS,
            defaultShortcut: "250",
            min: "0",
            max: entry.remaining_amount,
            step: "250",
            inputMode: "numeric",
            stepperLabel: "nominal pembayaran",
            integerOnly: true,
            required: true,
          })}</label>
          <label><span>Tanggal pembayaran *</span><input name="payment_date" type="date" value="${today}" required /></label>
          <label><span>Catatan</span><input name="payment_note" maxlength="500" placeholder="Keterangan tambahan, jika ada" /></label>
          <p class="form-error" id="debt-payment-error" role="alert"></p>
          <button class="primary-button" type="submit">Simpan pembayaran</button>
        </form>`;
        root.querySelector("#debt-close-detail").addEventListener("click", () => {
          currentPaymentRequestId = null;
          root.querySelector("#debt-detail").replaceChildren();
        });
        return;
      }
      const paymentRows = (entry.payments || []).map((payment) => `<tr><td>${escapeHtml(formatJakartaDate(payment.payment_date))}</td><td>${formatRupiahExact(payment.amount)}</td><td>${escapeHtml(payment.note || "—")}</td></tr>`).join("");
      const historyRows = (entry.history || []).map((history) => `<li>${historySummary(history)} · ${escapeHtml(formatJakartaDate(history.created_at.slice(0, 10)))}</li>`).join("");
      root.querySelector("#debt-detail").innerHTML = `<section class="panel debt-detail">
        <header class="panel__header"><div><span class="eyebrow">Rincian</span><h3>${escapeHtml(entry.party_name)} · ${DIRECTIONS[entry.direction]}</h3></div><button class="text-button" type="button" id="debt-close-detail">Tutup</button></header>
        <p>${escapeHtml(entry.description)} · Sisa ${formatRupiahExact(entry.remaining_amount)} · ${STATUSES[entry.status]}</p>
        <h4>Riwayat pembayaran</h4><div class="table-wrap"><table class="data-table"><thead><tr><th>Tanggal</th><th>Jumlah</th><th>Catatan</th></tr></thead><tbody>${paymentRows || '<tr><td colspan="3" class="table-message">Belum ada pembayaran.</td></tr>'}</tbody></table></div>
        <h4>Riwayat perubahan</h4><ul>${historyRows || "<li>Belum ada perubahan.</li>"}</ul>
      </section>`;
      root.querySelector("#debt-close-detail").addEventListener("click", () => root.querySelector("#debt-detail").replaceChildren());
    } catch (caught) {
      notify(caught.message || "Gagal memproses catatan.", "error");
    }
  });

  root.querySelector("#debt-detail").addEventListener("submit", async (event) => {
    if (event.target.id !== "debt-payment-form") return;
    event.preventDefault();
    if (savingPayment) return;
    const paymentForm = event.target;
    const amount = paymentForm.elements.payment_amount.value;
    const remaining = paymentForm.dataset.remaining;
    const error = paymentForm.querySelector("#debt-payment-error");
    error.textContent = "";
    if (!isWholeRupiahAmount(amount) || compareDecimal(amount, remaining, 4) > 0) {
      error.textContent = "Jumlah pembayaran harus berupa Rupiah bulat, lebih dari Rp0, dan tidak boleh melebihi sisa.";
      return;
    }
    if (!paymentForm.elements.payment_date.value) {
      error.textContent = "Pilih tanggal pembayaran.";
      return;
    }
    savingPayment = true;
    const paymentPayload = JSON.stringify([
      paymentForm.dataset.debtId,
      amount,
      paymentForm.elements.payment_date.value,
      paymentForm.elements.payment_note.value.trim(),
    ]);
    if (!currentPaymentRequestId || currentPaymentRequestId.payload !== paymentPayload) {
      currentPaymentRequestId = { payload: paymentPayload, requestId: crypto.randomUUID() };
    }
    const submit = paymentForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await addDebtPayment({
        debtId: paymentForm.dataset.debtId,
        amount,
        paymentDate: paymentForm.elements.payment_date.value,
        note: paymentForm.elements.payment_note.value.trim(),
        requestId: currentPaymentRequestId.requestId,
      });
      root.querySelector("#debt-detail").replaceChildren();
      await load();
      currentPaymentRequestId = null;
      notify("Pembayaran berhasil dicatat.");
    } catch (caught) {
      error.textContent = caught.message || "Pembayaran gagal dicatat.";
      submit.disabled = false;
    } finally {
      savingPayment = false;
    }
  });

  load();
  return root;
}
