import { formatNumberId } from "./numberFormat.js";

export function formatRupiahExact(value) {
  const formatted = formatNumberId(value);
  if (formatted === "—") return formatted;
  return formatted.startsWith("-")
    ? `-Rp${formatted.slice(1)}`
    : `Rp${formatted}`;
}

export function formatRupiah(value) {
  return formatRupiahExact(value);
}
