export function toExcelNumber(value) {
  if (value === null || value === undefined || value === "") return "";
  const text = String(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return text;
  const significantDigits = text
    .replace(/^-/, "")
    .replace(".", "")
    .replace(/^0+/, "")
    .replace(/0+$/, "");
  if (significantDigits.length > 15) return text;
  const numeric = Number(text);
  return Number.isFinite(numeric) ? numeric : text;
}
