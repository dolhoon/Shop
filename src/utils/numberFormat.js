function expandExponent(value) {
  const match = /^([+-]?)(\d+)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(value);
  if (!match) return value;

  const exponent = Number(match[4]);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 100) return value;

  const integer = match[2];
  const fraction = match[3] || "";
  const digits = integer + fraction;
  const decimalPosition = integer.length + exponent;
  if (decimalPosition <= 0) {
    return `${match[1]}0.${"0".repeat(-decimalPosition)}${digits}`;
  }
  if (decimalPosition >= digits.length) {
    return `${match[1]}${digits}${"0".repeat(decimalPosition - digits.length)}`;
  }
  return `${match[1]}${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

export function formatNumberId(value) {
  const raw = value === null || value === undefined || value === ""
    ? "0"
    : String(value).trim();
  const expanded = expandExponent(raw);
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(expanded);
  if (!match) return "—";

  const integer = match[2].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const fraction = (match[3] || "").replace(/0+$/, "");
  const isZero = BigInt(match[2]) === 0n && !fraction;
  const sign = match[1] === "-" && !isZero ? "-" : "";
  return `${sign}${integer}${fraction ? `,${fraction}` : ""}`;
}

export function formatQuantity(value) {
  return formatNumberId(value);
}

export function formatPercent(value) {
  const formatted = formatNumberId(value);
  return formatted === "—" ? formatted : `${formatted}%`;
}
