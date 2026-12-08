import { isOwner } from "../utils/permissions.js";

export function Sidebar(profile) {
  const ownerOnly = isOwner(profile);
  return `
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand__mark">TU</div>
        <div>
          <strong>Toko Ujang</strong>
          <span>Manajemen Toko</span>
        </div>
      </div>
      <nav class="nav" aria-label="Navigasi utama">
        <a href="#/dashboard" data-route="dashboard"><span>▦</span><b>Ringkasan</b></a>
        <a href="#/products" data-route="products"><span>▤</span><b>Produk</b></a>
        <a href="#/categories" data-route="categories"><span>▧</span><b>Kategori</b></a>
        <a href="#/stock" data-route="stock"><span>⇄</span><b>Stok</b></a>
        <a href="#/usage" data-route="usage"><span>−</span><b>Barang Dipakai</b></a>
        <a href="#/sales" data-route="sales"><span>↗</span><b>Kasir</b></a>
        ${ownerOnly ? `
          <a href="#/purchases" data-route="purchases"><span>↓</span><b>Pembelian</b></a>
          <a href="#/suppliers" data-route="suppliers"><span>◎</span><b>Pemasok</b></a>
          <a href="#/debts" data-route="debts"><span>↔</span><b>Utang & Piutang</b></a>
          <a href="#/reports" data-route="reports"><span>◫</span><b>Laporan</b></a>
          <a href="#/settings" data-route="settings"><span>⚙</span><b>Pengaturan</b></a>
        ` : ""}
      </nav>
      <div class="sidebar__footer">
        <span class="status-dot"></span>
        <span>Status database</span>
      </div>
    </aside>
  `;
}
