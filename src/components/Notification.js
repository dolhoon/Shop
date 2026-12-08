export function notify(message, type = "success") {
  const existing = document.querySelector(".notification");
  existing?.remove();

  const element = document.createElement("div");
  element.className = `notification notification--${type}`;
  element.setAttribute("role", "status");
  element.textContent = message;
  document.body.appendChild(element);
  window.setTimeout(() => element.remove(), 4000);
}
