export function Header(profile, title) {
  const initials = (profile.full_name || "Pengguna")
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return `
    <header class="topbar">
      <button class="icon-button menu-button" id="menu-button" type="button" aria-label="Buka menu">☰</button>
      <div>
        <span class="eyebrow">Toko Ujang</span>
        <h1>${title}</h1>
      </div>
      <div class="topbar__actions">
        <button class="icon-button" type="button" aria-label="Notifikasi">◌</button>
        <div class="profile-chip" title="${profile.full_name}">
          <div class="avatar">${initials}</div>
          <div class="profile-chip__text">
            <strong>${profile.full_name}</strong>
            <span>${profile.role === "owner" ? "Pemilik" : "Staf"}</span>
          </div>
        </div>
        <button class="text-button" id="logout-button" type="button">Keluar</button>
      </div>
    </header>
  `;
}
