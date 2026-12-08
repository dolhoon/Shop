import { formatNumberId } from "./numberFormat.js";

function withRupiahPrefix(formatted) {
  if (formatted === "—") return formatted;
  return formatted.startsWith("-")
    ? `-Rp${formatted.slice(1)}`
    : `Rp${formatted}`;
}

export function formatRupiahExact(value) {
  return withRupiahPrefix(formatNumberId(value));
}

export function formatRupiah(value, options) {
  return withRupiahPrefix(formatNumberId(value, options));
}
