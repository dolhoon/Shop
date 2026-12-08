import { addMoney, compareDecimal, isDecimalValue, subtractMoney } from "./decimal.js";
import { escapeHtml } from "./escapeHtml.js";
import { formatRupiahExact } from "./currency.js";

export const DEFAULT_PRICE_SHORTCUTS = Object.freeze(["250", "500", "1000", "5000"]);

function validShortcuts(shortcuts) {
  const values = Array.isArray(shortcuts) ? shortcuts : DEFAULT_PRICE_SHORTCUTS;
  const filtered = values
    .map(String)
    .filter((value) => isDecimalValue(value, 4, { min: "0.0001" }));
  return filtered.length ? [...new Set(filtered)] : [...DEFAULT_PRICE_SHORTCUTS];
}

export function priceInputMarkup({
  id = "",
  name = "",
  className = "",
  value = "",
  ariaLabel = "Harga",
  shortcuts = DEFAULT_PRICE_SHORTCUTS,
  defaultShortcut = "500",
  min = "0",
  max = null,
  step = "any",
  inputMode = "decimal",
  stepperLabel = "harga",
  integerOnly = false,
  required = false,
} = {}) {
  const options = validShortcuts(shortcuts);
  const requestedDefault = String(defaultShortcut);
  const selected = options.includes(requestedDefault) ? requestedDefault : options[0];
  return `<div class="price-input-control" data-price-control ${integerOnly ? "data-integer-only" : ""}>
    <button class="price-step-button" type="button" data-price-direction="-1" aria-label="Kurangi ${escapeHtml(stepperLabel)}">−</button>
    <input type="number" min="${escapeHtml(min)}" ${max === null ? "" : `max="${escapeHtml(max)}"`} step="${escapeHtml(step)}" inputmode="${escapeHtml(inputMode)}" aria-label="${escapeHtml(ariaLabel)}" ${id ? `id="${escapeHtml(id)}"` : ""} ${name ? `name="${escapeHtml(name)}"` : ""} ${className ? `class="${escapeHtml(className)}"` : ""} value="${escapeHtml(value)}" ${required ? "required" : ""} />
    <select class="price-step-select" aria-label="Nilai kenaikan ${escapeHtml(stepperLabel)}">
      ${options.map((option) => `<option value="${escapeHtml(option)}" ${option === selected ? "selected" : ""}>${escapeHtml(formatRupiahExact(option))}</option>`).join("")}
    </select>
    <button class="price-step-button" type="button" data-price-direction="1" aria-label="Tambah ${escapeHtml(stepperLabel)}">+</button>
  </div>`;
}

export function bindPriceInputSteppers(root) {
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-price-direction]");
    if (!button || !root.contains(button)) return;
    const control = button.closest("[data-price-control]");
    const input = control?.querySelector("input");
    const shortcut = control?.querySelector(".price-step-select")?.value;
    if (!input || input.disabled || !isDecimalValue(shortcut, 4, { min: "0.0001" })) return;

    const current = input.value || "0";
    if (control.hasAttribute("data-integer-only")) {
      if (!/^\d+$/.test(current) || !/^\d+$/.test(shortcut)) return;
      const currentAmount = BigInt(current);
      const change = BigInt(shortcut);
      const next = button.dataset.priceDirection === "1"
        ? currentAmount + change
        : currentAmount > change ? currentAmount - change : 0n;
      input.value = String(next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }

    if (!isDecimalValue(current, 4, { min: "0" })) return;
    let next = button.dataset.priceDirection === "1"
      ? addMoney(current, shortcut)
      : subtractMoney(current, shortcut);
    if (compareDecimal(next, "0", 4) < 0) next = "0";
    input.value = next;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
