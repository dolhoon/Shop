import { createCategory, deleteCategory, listCategories, updateCategory } from "../services/categoryService.js";
import { Modal } from "../components/Modal.js";
import { notify } from "../components/Notification.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { isOwner } from "../utils/permissions.js";

export function Categories(profile) {
  const owner = isOwner(profile);
  const root = document.createElement("section");
  root.innerHTML = `
    <section class="panel">
      <header class="panel__header">
        <div><span class="eyebrow">Daftar kategori</span><h2>Kategori produk</h2></div>
        ${owner ? '<button class="primary-button toolbar-button" id="add-category" type="button">Tambah kategori</button>' : ""}
      </header>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Nama kategori</th><th>Deskripsi</th><th>Aksi</th></tr></thead>
          <tbody id="categories-body"><tr><td colspan="3" class="table-message">Memuat kategori...</td></tr></tbody>
        </table>
      </div>
    </section>
  `;

  const body = root.querySelector("#categories-body");
  const modal = new Modal();
  let categories = [];

  function render() {
    if (!categories.length) {
      body.innerHTML = '<tr><td colspan="3" class="table-message">Belum ada kategori.</td></tr>';
      return;
    }
    body.innerHTML = categories.map((category) => `
      <tr>
        <td><strong>${escapeHtml(category.name)}</strong></td>
        <td>${escapeHtml(category.description || "-")}</td>
        <td><div class="row-actions">
          ${owner ? `<button class="text-button row-action" data-edit="${category.id}" type="button">Edit</button>
          <button class="text-button row-action row-action--danger" data-delete="${category.id}" type="button">Hapus</button>` : "—"}
        </div></td>
      </tr>
    `).join("");
  }

  async function load() {
    body.innerHTML = '<tr><td colspan="3" class="table-message">Memuat kategori...</td></tr>';
    try {
      categories = await listCategories();
      render();
    } catch (error) {
      body.innerHTML = `<tr><td colspan="3" class="table-message table-message--error">${escapeHtml(error.message || "Gagal memuat kategori.")}</td></tr>`;
      notify(error.message || "Gagal memuat kategori.", "error");
    }
  }

  function openForm(category = null) {
    const editing = Boolean(category);
    modal.title = editing ? "Edit kategori" : "Tambah kategori";
    modal.open(`
      <form class="entity-form" id="category-form" novalidate>
        <label><span>Nama kategori *</span><input name="name" maxlength="120" required value="${escapeHtml(category?.name || "")}" /></label>
        <label><span>Deskripsi</span><textarea name="description" rows="3" maxlength="500">${escapeHtml(category?.description || "")}</textarea></label>
        <p class="form-error" id="category-form-error" role="alert"></p>
        <div class="form-actions">
          <button class="secondary-button modal-cancel" type="button">Batal</button>
          <button class="primary-button" type="submit">${editing ? "Simpan perubahan" : "Tambah kategori"}</button>
        </div>
      </form>
    `);

    const form = document.querySelector("#category-form");
    const formError = form.querySelector("#category-form-error");
    form.querySelector(".modal-cancel").addEventListener("click", () => modal.close());
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const name = String(data.get("name") || "").trim();
      if (!name) {
        formError.textContent = "Nama kategori wajib diisi.";
        return;
      }
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      button.textContent = "Menyimpan...";
      try {
        const changes = {
          name,
          description: String(data.get("description") || "").trim(),
        };
        if (editing) {
          await updateCategory(category.id, changes);
        } else {
          await createCategory(changes);
        }
        modal.close();
        await load();
        notify(editing ? "Kategori berhasil diperbarui." : "Kategori berhasil ditambahkan.");
      } catch (error) {
        formError.textContent = error.message || "Gagal menyimpan kategori.";
      } finally {
        button.disabled = false;
        button.textContent = editing ? "Simpan perubahan" : "Tambah kategori";
      }
    });
  }

  root.querySelector("#add-category")?.addEventListener("click", () => openForm());

  body.addEventListener("click", async (event) => {
    if (!owner) return;
    const editButton = event.target.closest("[data-edit]");
    if (editButton) {
      const category = categories.find((item) => item.id === editButton.dataset.edit);
      if (category) openForm(category);
      return;
    }
    const deleteButton = event.target.closest("[data-delete]");
    if (!deleteButton) return;
    const category = categories.find((item) => item.id === deleteButton.dataset.delete);
    if (!category || !window.confirm(`Hapus kategori "${category.name}"? Kategori yang digunakan produk tidak dapat dihapus.`)) return;
    deleteButton.disabled = true;
    try {
      await deleteCategory(category.id);
      await load();
      notify("Kategori berhasil dihapus.");
    } catch (error) {
      notify(error.message || "Gagal menghapus kategori.", "error");
      deleteButton.disabled = false;
    }
  });

  load();
  return root;
}
