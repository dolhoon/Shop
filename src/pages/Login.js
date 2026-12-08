import { signIn } from "../services/authService.js";
import { validateEmail, validatePassword } from "../utils/validation.js";

export function Login(onAuthenticated) {
  const root = document.createElement("main");
  root.className = "login-page";
  root.innerHTML = `
    <section class="login-visual" aria-hidden="true">
      <div class="login-visual__content">
        <div class="brand brand--light">
          <div class="brand__mark">TU</div>
          <div><strong>Toko Ujang</strong><span>Manajemen Toko</span></div>
        </div>
        <blockquote>Kelola stok dan transaksi toko.</blockquote>
      </div>
    </section>
    <section class="login-panel">
      <form class="login-card" id="login-form" novalidate>
        <div class="login-card__heading">
          <span class="eyebrow">Masuk</span>
          <h1>Masuk ke akun</h1>
        </div>
        <label>
          <span>Email</span>
          <input id="email" name="email" type="email" autocomplete="email"
            placeholder="nama@toko.com" required />
        </label>
        <label>
          <span>Kata sandi</span>
          <input id="password" name="password" type="password"
            autocomplete="current-password" placeholder="Masukkan kata sandi" required />
        </label>
        <p class="form-error" id="login-error" role="alert"></p>
        <button class="primary-button" id="login-submit" type="submit">
          <span>Masuk</span>
        </button>
      </form>
    </section>
  `;

  const form = root.querySelector("#login-form");
  const error = root.querySelector("#login-error");
  const submit = root.querySelector("#login-submit");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = form.email.value;
    const password = form.password.value;
    error.textContent = "";

    if (!validateEmail(email)) {
      error.textContent = "Masukkan alamat email yang valid.";
      form.email.focus();
      return;
    }
    if (!validatePassword(password)) {
      error.textContent = "Kata sandi minimal 6 karakter.";
      form.password.focus();
      return;
    }

    submit.disabled = true;
    submit.innerHTML = "<span>Memproses...</span>";
    try {
      await signIn(email, password);
      await onAuthenticated();
    } catch (caught) {
      error.textContent =
        caught?.message === "Invalid login credentials"
          ? "Email atau kata sandi salah."
          : caught?.message || "Gagal masuk. Periksa koneksi Anda.";
    } finally {
      submit.disabled = false;
      submit.innerHTML = "<span>Masuk</span>";
    }
  });

  return root;
}
