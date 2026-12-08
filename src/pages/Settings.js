import { notify } from "../components/Notification.js";
import { manageAccounts } from "../services/accountService.js";
import {
  getStoreLogoUrl,
  getStorePreferences,
  removeStoreLogo,
  updateStorePreferences,
  uploadStoreLogo,
} from "../services/settingsService.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { DEFAULT_PRICE_SHORTCUTS } from "../utils/priceInput.js";
import { isDecimalValue } from "../utils/decimal.js";

const LOGO_TYPES = ["image/jpeg", "image/png", "image/webp"];

function settingsErrorMessage(error) {
  const message = String(error?.message || "");
  if (/receipt_footer/i.test(message)) {
    return "Kolom footer struk belum tersedia. Pastikan migration 010_receipt_footer.sql sudah dijalankan di Supabase.";
  }
  return message || "Pengaturan toko gagal diproses.";
}

function displayDate(value) {
  if (!value) return "Belum pernah masuk";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Tanggal tidak tersedia"
    : new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(date);
}

function accountMessage(row, currentUserId) {
  const name = row.full_name || row.email || "Pengguna";
  return `<article class="settings-user" data-user-id="${escapeHtml(row.id)}">
    <div class="settings-user__identity">
      <strong>${escapeHtml(name)}</strong>
      <span>${escapeHtml(row.email)}</span>
      <small>Terakhir masuk: ${escapeHtml(displayDate(row.last_sign_in_at))}</small>
    </div>
    <label class="settings-user__role"><span>Peran</span>
      <select data-user-role aria-label="Peran ${escapeHtml(name)}" ${row.id === currentUserId ? "disabled" : ""}>
        <option value="staff" ${row.role === "staff" ? "selected" : ""}>Staf</option>
        <option value="owner" ${row.role === "owner" ? "selected" : ""}>Owner</option>
      </select>
    </label>
    <div class="settings-user__actions">
      <span class="badge ${row.is_active ? "badge--success" : "badge--danger"}">${row.is_active ? "Aktif" : "Nonaktif"}</span>
      <button class="text-button" type="button" data-save-role ${row.id === currentUserId ? "disabled" : ""}>Simpan peran</button>
      ${row.role === "staff" && row.id !== currentUserId
        ? `<button class="text-button row-action--danger" type="button" data-toggle-active="${!row.is_active}">${row.is_active ? "Nonaktifkan" : "Aktifkan"}</button>`
        : ""}
    </div>
  </article>`;
}

export function Settings(profile) {
  const root = document.createElement("section");
  root.className = "settings-page";
  root.innerHTML = `
    <p class="form-error settings-error" id="settings-error" role="alert"></p>
    <p class="settings-status" id="settings-status" aria-live="polite">Memuat pengaturan...</p>
    <form class="settings-form" id="settings-form" novalidate>
      <fieldset id="settings-fields" disabled>
        <section class="panel settings-panel">
          <header class="panel__header"><div><span class="eyebrow">Profil toko</span><h2>Informasi toko</h2></div></header>
          <div class="form-grid">
            <label><span>Nama toko *</span><input name="store_name" maxlength="160" required /></label>
            <label><span>Nomor telepon</span><input name="phone" maxlength="40" autocomplete="tel" /></label>
          </div>
          <label><span>Alamat toko</span><textarea name="address" rows="2" maxlength="1000"></textarea></label>
          <label><span>Logo toko</span><input id="store-logo" type="file" accept="image/jpeg,image/png,image/webp" /><small>JPEG, PNG, atau WebP. Maksimal 5 MB.</small></label>
          <div class="settings-logo-row">
            <img id="store-logo-preview" alt="Pratinjau logo toko" hidden />
            <span id="store-logo-empty" class="muted">Belum ada logo.</span>
            <button class="text-button row-action--danger" id="remove-store-logo" type="button" hidden>Hapus logo</button>
          </div>
        </section>

        <section class="panel settings-panel">
          <header class="panel__header"><div><span class="eyebrow">Informasi pelanggan</span><h2>Pengaturan struk</h2></div></header>
          <div class="form-grid">
            <label><span>Ukuran kertas</span><select name="receipt_paper_size">
              <option value="58mm">Thermal 58 mm</option><option value="80mm">Thermal 80 mm</option><option value="a4">A4</option>
            </select></label>
            <label class="checkbox-label"><input name="receipt_show_address" type="checkbox" /><span>Tampilkan alamat di struk</span></label>
            <label class="checkbox-label"><input name="receipt_show_phone" type="checkbox" /><span>Tampilkan telepon di struk</span></label>
          </div>
          <label><span>Pesan pembuka / informasi tambahan</span><textarea name="receipt_header" rows="2" maxlength="500" placeholder="Contoh: Selamat berbelanja"></textarea></label>
          <label><span>Informasi pembayaran</span><textarea name="receipt_payment_info" rows="2" maxlength="500" placeholder="Opsional"></textarea></label>
          <label><span>Pesan penutup</span><textarea name="receipt_footer" rows="2" maxlength="500" placeholder="Contoh: Terima kasih sudah berbelanja"></textarea></label>
          <p class="form-note">Perubahan ini dipakai untuk struk berikutnya; transaksi dan rincian yang sudah tersimpan tidak diubah.</p>
          <div class="receipt-preview-wrap">
            <h3>Pratinjau struk</h3>
            <article id="receipt-preview" class="receipt-preview">
              <p class="receipt-preview__notice">Pratinjau pengaturan, bukan transaksi.</p>
              <img id="receipt-preview-logo" alt="" hidden />
              <strong id="preview-store-name">Toko Ujang</strong>
              <span id="preview-store-address"></span><span id="preview-store-phone"></span>
              <p id="preview-receipt-header"></p>
              <hr /><span>Contoh barang · 1 × Rp10.000</span><strong>Jumlah · Rp10.000</strong>
              <p id="preview-payment-info"></p><p id="preview-receipt-footer"></p>
            </article>
          </div>
        </section>

        <section class="panel settings-panel">
          <header class="panel__header"><div><span class="eyebrow">Aturan harian</span><h2>Pengaturan operasional</h2></div></header>
          <div class="form-grid">
            <label><span>Default batas stok minimum</span><input name="default_minimum_stock" type="number" min="0" step="any" inputmode="decimal" /></label>
            <label><span>Peringatan kedaluwarsa (hari)</span><input name="expiration_warning_days" type="number" min="0" max="3650" step="1" inputmode="numeric" /></label>
            <label class="checkbox-label"><input name="low_stock_alert_enabled" type="checkbox" /><span>Aktifkan peringatan stok rendah</span></label>
            <label class="checkbox-label"><input name="expiration_alert_enabled" type="checkbox" /><span>Aktifkan peringatan kedaluwarsa</span></label>
            <label><span>Format angka</span><select disabled><option>Indonesia · 1.234,5</option></select><small>Format tetap mengikuti standar aplikasi.</small></label>
            <label><span>Zona waktu laporan</span><input value="Asia/Jakarta" readonly /></label>
          </div>
        </section>

        <section class="panel settings-panel">
          <header class="panel__header"><div><span class="eyebrow">Bantuan input</span><h2>Shortcut kenaikan harga</h2></div></header>
          <label><span>Nilai shortcut, satu per baris (maksimal 8)</span><textarea name="price_shortcuts" rows="4" maxlength="120"></textarea><small>Contoh default: 250, 500, 1000, 5000. Untuk pecahan gunakan koma, misalnya 250,5. Harga tetap bisa diketik manual.</small></label>
        </section>
        <p class="form-error" id="settings-form-error" role="alert"></p>
        <button class="primary-button settings-save" type="submit" id="save-settings">Simpan pengaturan</button>
      </fieldset>
    </form>

    <section class="panel settings-panel settings-accounts">
      <header class="panel__header"><div><span class="eyebrow">Akses aplikasi</span><h2>Akun dan staf</h2><p class="muted">Undangan dikirim lewat email. Password tidak ditampilkan atau disimpan oleh aplikasi.</p></div></header>
      <form class="settings-invite-form" id="invite-form" novalidate>
        <label><span>Nama staf *</span><input name="full_name" maxlength="160" required /></label>
        <label><span>Email *</span><input name="email" type="email" maxlength="254" required autocomplete="email" /></label>
        <button class="secondary-button" type="submit" id="invite-staff">Undang staf</button>
      </form>
      <p class="form-error" id="accounts-error" role="alert"></p>
      <div id="account-list" class="settings-user-list"><p class="muted">Memuat pengguna...</p></div>
    </section>
  `;

  const form = root.querySelector("#settings-form");
  const fields = root.querySelector("#settings-fields");
  const settingsError = root.querySelector("#settings-form-error");
  const logoInput = root.querySelector("#store-logo");
  const preview = root.querySelector("#receipt-preview");
  const previewLogo = root.querySelector("#receipt-preview-logo");
  const logoPreview = root.querySelector("#store-logo-preview");
  let settings = null;
  let pendingLogo = null;
  let removeLogo = false;
  let objectUrl = null;
  let accounts = [];
  let accountRequest = 0;

  function setLogoPreview(path) {
    const url = path ? getStoreLogoUrl(path) : null;
    logoPreview.hidden = !url;
    root.querySelector("#store-logo-empty").hidden = Boolean(url);
    root.querySelector("#remove-store-logo").hidden = !url;
    if (url) logoPreview.src = url;
    previewLogo.hidden = !url;
    if (url) previewLogo.src = url;
  }

  function updateReceiptPreview() {
    const data = new FormData(form);
    root.querySelector("#preview-store-name").textContent = String(data.get("store_name") || "Nama toko");
    const addressVisible = form.elements.namedItem("receipt_show_address").checked;
    const phoneVisible = form.elements.namedItem("receipt_show_phone").checked;
    const address = root.querySelector("#preview-store-address");
    const phone = root.querySelector("#preview-store-phone");
    address.textContent = addressVisible ? String(data.get("address") || "") : "";
    phone.textContent = phoneVisible ? String(data.get("phone") || "") : "";
    root.querySelector("#preview-receipt-header").textContent = String(data.get("receipt_header") || "");
    root.querySelector("#preview-payment-info").textContent = String(data.get("receipt_payment_info") || "");
    root.querySelector("#preview-receipt-footer").textContent = String(data.get("receipt_footer") || "");
    preview.dataset.paperSize = String(data.get("receipt_paper_size") || "80mm");
  }

  function populateSettings(data) {
    settings = data;
    form.elements.namedItem("store_name").value = data.store_name || "";
    form.elements.namedItem("address").value = data.address || "";
    form.elements.namedItem("phone").value = data.phone || "";
    form.elements.namedItem("receipt_header").value = data.receipt_header || "";
    form.elements.namedItem("receipt_footer").value = data.receipt_footer || "";
    form.elements.namedItem("receipt_payment_info").value = data.receipt_payment_info || "";
    form.elements.namedItem("receipt_show_address").checked = Boolean(data.receipt_show_address);
    form.elements.namedItem("receipt_show_phone").checked = Boolean(data.receipt_show_phone);
    form.elements.namedItem("receipt_paper_size").value = data.receipt_paper_size || "80mm";
    form.elements.namedItem("default_minimum_stock").value = data.default_minimum_stock || "0";
    form.elements.namedItem("expiration_warning_days").value = String(data.expiration_warning_days ?? 30);
    form.elements.namedItem("low_stock_alert_enabled").checked = Boolean(data.low_stock_alert_enabled);
    form.elements.namedItem("expiration_alert_enabled").checked = Boolean(data.expiration_alert_enabled);
    const shortcutValues = (data.price_shortcuts || DEFAULT_PRICE_SHORTCUTS).map(String);
    form.elements.namedItem("price_shortcuts").value = shortcutValues.join("\n");
    setLogoPreview(data.store_logo_path);
    updateReceiptPreview();
    fields.disabled = false;
    root.querySelector("#settings-status").textContent = "Pengaturan dimuat dari Supabase.";
  }

  async function loadSettings() {
    fields.disabled = true;
    root.querySelector("#settings-status").textContent = "Memuat pengaturan toko...";
    try {
      populateSettings(await getStorePreferences());
    } catch (error) {
      root.querySelector("#settings-status").textContent = "Pengaturan belum dapat dimuat.";
      const message = settingsErrorMessage(error);
      root.querySelector("#settings-error").textContent = message;
      notify(message, "error");
    }
  }

  function parseShortcuts(raw) {
    const values = String(raw || "")
      .split(/\r?\n/)
      .map((value) => value.trim())
      .map((value) => value.replace(",", "."))
      .filter(Boolean);
    if (values.length < 1 || values.length > 8 ||
        values.some((value) => !isDecimalValue(value, 4, { min: "0.0001" }))) {
      throw new Error("Shortcut harga harus berisi 1–8 nilai positif, maksimal 4 desimal.");
    }
    return [...new Set(values)];
  }

  function serializeSettings() {
    const data = new FormData(form);
    const storeName = String(data.get("store_name") || "").trim();
    const minimumStock = String(data.get("default_minimum_stock") || "");
    const expirationDays = String(data.get("expiration_warning_days") || "");
    if (!storeName) throw new Error("Nama toko wajib diisi.");
    if (!isDecimalValue(minimumStock, 6, { min: "0" })) {
      throw new Error("Batas stok minimum harus berupa angka nol atau lebih, maksimal 6 desimal.");
    }
    if (!/^\d{1,4}$/.test(expirationDays) || Number(expirationDays) > 3650) {
      throw new Error("Peringatan kedaluwarsa harus antara 0 sampai 3650 hari.");
    }
    return {
      store_name: storeName,
      address: String(data.get("address") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      receipt_header: String(data.get("receipt_header") || "").trim(),
      receipt_footer: String(data.get("receipt_footer") || "").trim(),
      receipt_show_address: form.elements.namedItem("receipt_show_address").checked,
      receipt_show_phone: form.elements.namedItem("receipt_show_phone").checked,
      receipt_paper_size: String(data.get("receipt_paper_size") || ""),
      receipt_payment_info: String(data.get("receipt_payment_info") || "").trim(),
      store_logo_path: settings.store_logo_path || null,
      expiration_warning_days: Number(expirationDays),
      default_minimum_stock: minimumStock,
      low_stock_alert_enabled: form.elements.namedItem("low_stock_alert_enabled").checked,
      expiration_alert_enabled: form.elements.namedItem("expiration_alert_enabled").checked,
      price_shortcuts: parseShortcuts(data.get("price_shortcuts")),
    };
  }

  async function saveSettings(event) {
    event.preventDefault();
    settingsError.textContent = "";
    let preferences;
    try {
      preferences = serializeSettings();
    } catch (error) {
      settingsError.textContent = error.message || "Periksa pengaturan toko.";
      return;
    }

    const button = root.querySelector("#save-settings");
    button.disabled = true;
    button.textContent = "Menyimpan...";
    let uploadedPath = null;
    const oldLogoPath = settings.store_logo_path;
    try {
      if (pendingLogo) {
        uploadedPath = await uploadStoreLogo(pendingLogo);
        preferences.store_logo_path = uploadedPath;
      } else if (removeLogo) {
        preferences.store_logo_path = null;
      }
      const saved = await updateStorePreferences(preferences);
      settings = saved;
      pendingLogo = null;
      removeLogo = false;
      logoInput.value = "";
      populateSettings(saved);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      if ((uploadedPath || preferences.store_logo_path === null) && oldLogoPath && oldLogoPath !== preferences.store_logo_path) {
        try {
          await removeStoreLogo(oldLogoPath);
        } catch (error) {
          notify(`Pengaturan tersimpan, tetapi logo lama gagal dihapus: ${error.message}`, "error");
          return;
        }
      }
      notify("Pengaturan toko berhasil disimpan.");
    } catch (error) {
      if (uploadedPath) {
        try {
          await removeStoreLogo(uploadedPath);
        } catch (cleanupError) {
          settingsError.textContent = `${settingsErrorMessage(error)} File logo baru juga gagal dibersihkan: ${cleanupError.message}`;
          return;
        }
      }
      settingsError.textContent = settingsErrorMessage(error);
    } finally {
      button.disabled = false;
      button.textContent = "Simpan pengaturan";
    }
  }

  function renderAccounts() {
    const list = root.querySelector("#account-list");
    if (!accounts.length) {
      list.innerHTML = '<p class="muted">Belum ada pengguna.</p>';
      return;
    }
    list.innerHTML = accounts.map((account) => accountMessage(account, profile.id)).join("");
  }

  async function loadAccounts() {
    const requestId = ++accountRequest;
    const list = root.querySelector("#account-list");
    list.innerHTML = '<p class="muted">Memuat pengguna...</p>';
    try {
      const result = await manageAccounts({ action: "list" });
      if (requestId !== accountRequest) return;
      accounts = result.users;
      renderAccounts();
    } catch (error) {
      if (requestId !== accountRequest) return;
      list.innerHTML = `<p class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat akun.")}</p>`;
      root.querySelector("#accounts-error").textContent = error.message || "Gagal memuat akun.";
    }
  }

  form.addEventListener("input", updateReceiptPreview);
  form.addEventListener("change", updateReceiptPreview);
  form.addEventListener("submit", saveSettings);
  logoInput.addEventListener("change", () => {
    const file = logoInput.files?.[0];
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type) || file.size > 5 * 1024 * 1024) {
      logoInput.value = "";
      root.querySelector("#settings-error").textContent = "Logo harus JPEG, PNG, atau WebP dan maksimal 5 MB.";
      return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    pendingLogo = file;
    removeLogo = false;
    logoPreview.src = objectUrl;
    previewLogo.src = objectUrl;
    logoPreview.hidden = false;
    previewLogo.hidden = false;
    root.querySelector("#store-logo-empty").hidden = true;
    root.querySelector("#remove-store-logo").hidden = false;
  });
  root.querySelector("#remove-store-logo").addEventListener("click", () => {
    pendingLogo = null;
    removeLogo = true;
    logoInput.value = "";
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    setLogoPreview(null);
    previewLogo.hidden = true;
  });

  root.querySelector("#invite-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const inviteForm = event.currentTarget;
    const fullName = inviteForm.elements.namedItem("full_name").value.trim();
    const email = inviteForm.elements.namedItem("email").value.trim();
    const errorBox = root.querySelector("#accounts-error");
    errorBox.textContent = "";
    if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorBox.textContent = "Masukkan nama dan email staf yang valid.";
      return;
    }
    const button = root.querySelector("#invite-staff");
    button.disabled = true;
    button.textContent = "Mengirim undangan...";
    try {
      await manageAccounts({ action: "invite", full_name: fullName, email });
      inviteForm.reset();
      notify("Undangan staf berhasil dikirim.");
      await loadAccounts();
    } catch (error) {
      errorBox.textContent = error.message || "Gagal mengirim undangan.";
    } finally {
      button.disabled = false;
      button.textContent = "Undang staf";
    }
  });

  root.querySelector("#account-list").addEventListener("click", async (event) => {
    const row = event.target.closest("[data-user-id]");
    if (!row) return;
    const user = accounts.find((item) => item.id === row.dataset.userId);
    if (!user) return;
    const errorBox = root.querySelector("#accounts-error");
    errorBox.textContent = "";
    const roleButton = event.target.closest("[data-save-role]");
    const activeButton = event.target.closest("[data-toggle-active]");
    if (!roleButton && !activeButton) return;

    const button = roleButton || activeButton;
    if (activeButton && !window.confirm(`${activeButton.dataset.toggleActive === "true" ? "Aktifkan" : "Nonaktifkan"} akun ${user.email}?`)) return;
    button.disabled = true;
    try {
      if (roleButton) {
        const role = row.querySelector("[data-user-role]").value;
        await manageAccounts({ action: "set-role", user_id: user.id, role });
        notify("Peran pengguna berhasil diperbarui.");
      } else {
        await manageAccounts({
          action: "set-active",
          user_id: user.id,
          is_active: activeButton.dataset.toggleActive === "true",
        });
        notify("Status akun berhasil diperbarui.");
      }
      await loadAccounts();
    } catch (error) {
      errorBox.textContent = error.message || "Gagal memperbarui akun.";
      button.disabled = false;
    }
  });

  loadSettings();
  loadAccounts();
  return root;
}
