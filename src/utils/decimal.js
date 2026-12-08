function parseScaled(value, scale) {
  const text = String(value ?? "").trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) throw new Error("Masukkan angka desimal yang valid.");

  const fraction = match[3] || "";
  if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) {
    throw new Error(`Angka maksimal memiliki ${scale} angka desimal.`);
  }
  const digits = `${match[2]}${fraction.slice(0, scale).padEnd(scale, "0")}`;
  const result = BigInt(digits || "0");
  return match[1] === "-" ? -result : result;
}

function roundDivide(numerator, denominator) {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absoluteNumerator = numerator < 0n ? -numerator : numerator;
  const absoluteDenominator = denominator < 0n ? -denominator : denominator;
  const rounded = (absoluteNumerator + absoluteDenominator / 2n) / absoluteDenominator;
  return negative ? -rounded : rounded;
}

export function formatScaled(value, scale) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const whole = absolute / factor;
  const fraction = String(absolute % factor).padStart(scale, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function multiplyDecimal(left, right, leftScale, rightScale, resultScale) {
  const product = parseScaled(left, leftScale) * parseScaled(right, rightScale);
  const shift = leftScale + rightScale - resultScale;
  if (shift <= 0) return formatScaled(product * (10n ** BigInt(-shift)), resultScale);
  return formatScaled(roundDivide(product, 10n ** BigInt(shift)), resultScale);
}

export function calculateSubtotal(quantity, unitPrice) {
  return multiplyDecimal(quantity, unitPrice, 6, 4, 4);
}

export function calculateDiscount(subtotal, type, value) {
  const amountDue = parseScaled(subtotal, 4);
  const discountValue = parseScaled(value, 4);
  if (discountValue < 0n) throw new Error("Diskon tidak boleh negatif.");
  if (type === "none") {
    if (discountValue !== 0n) throw new Error("Nilai diskon harus nol jika diskon tidak digunakan.");
    return "0";
  }
  if (type === "amount") {
    if (discountValue > amountDue) throw new Error("Diskon tidak boleh melebihi subtotal.");
    return formatScaled(discountValue, 4);
  }
  if (type === "percent") {
    const percentLimit = 100n * 10_000n;
    if (discountValue > percentLimit) throw new Error("Diskon persentase maksimal 100%.");
    return formatScaled(roundDivide(amountDue * discountValue, percentLimit), 4);
  }
  throw new Error("Pilih jenis diskon yang valid.");
}

export function addMoney(left, right) {
  return formatScaled(parseScaled(left, 4) + parseScaled(right, 4), 4);
}

export function addDecimal(left, right, scale) {
  return formatScaled(parseScaled(left, scale) + parseScaled(right, scale), scale);
}

export function subtractMoney(left, right) {
  return formatScaled(parseScaled(left, 4) - parseScaled(right, 4), 4);
}

export function sumMoney(values) {
  const total = values.reduce((sum, value) => sum + parseScaled(value, 4), 0n);
  return formatScaled(total, 4);
}

export function divideDecimal(numerator, denominator, resultScale = 6) {
  const numeratorValue = parseScaled(numerator, 6);
  const denominatorValue = parseScaled(denominator, 6);
  if (denominatorValue === 0n) throw new Error("Pembagi tidak boleh nol.");
  return formatScaled(
    roundDivide(numeratorValue * (10n ** BigInt(resultScale)), denominatorValue),
    resultScale,
  );
}

export function compareDecimal(left, right, scale) {
  const a = parseScaled(left, scale);
  const b = parseScaled(right, scale);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function calculateRecommendedPrice(baseCost, conversionFactor, method, targetPercent) {
  const cost = parseScaled(multiplyDecimal(baseCost, conversionFactor, 4, 6, 4), 4);
  const percent = parseScaled(targetPercent, 4);
  const hundredPercent = 100n * 10_000n;
  if (percent < 0n || (method === "margin" && percent >= hundredPercent)) {
    throw new Error("Target margin harus kurang dari 100%.");
  }
  if (method === "markup") {
    return formatScaled(roundDivide(cost * (hundredPercent + percent), hundredPercent), 4);
  }
  if (method === "margin") {
    return formatScaled(roundDivide(cost * hundredPercent, hundredPercent - percent), 4);
  }
  throw new Error("Pilih metode markup atau margin.");
}

export function calculatePriceMetrics(baseCost, conversionFactor, sellingPrice) {
  const cost = parseScaled(multiplyDecimal(baseCost, conversionFactor, 4, 6, 4), 4);
  const price = parseScaled(sellingPrice, 4);
  const profit = price - cost;
  return {
    profit: formatScaled(profit, 4),
    marginPercent: price > 0n ? formatScaled(roundDivide(profit * 10_000n, price), 2) : null,
    belowCost: price < cost,
  };
}

export function isDecimalValue(value, scale, { min = null, maxExclusive = null } = {}) {
  try {
    const parsed = parseScaled(value, scale);
    if (min !== null && parsed < parseScaled(min, scale)) return false;
    if (maxExclusive !== null && parsed >= parseScaled(maxExclusive, scale)) return false;
    return true;
  } catch {
    return false;
  }
}
