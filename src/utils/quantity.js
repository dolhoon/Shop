import { addDecimal, compareDecimal, isDecimalValue } from "./decimal.js";

const FINE_DECIMAL_UNITS = new Set([
  "g", "gram", "grams", "gramme", "grammes", "mg", "milligram",
  "milligrams", "ml", "milliliter", "milliliters", "millilitre",
  "millilitres", "cm", "centimeter", "centimeters",
]);

const DECIMAL_UNITS = new Set([
  "kg", "kilogram", "kilograms", "kilogramme", "kilogrammes",
  "l", "liter", "liters", "litre", "litres", "m", "meter",
  "meters", "metre", "metres", "ton", "tonne", "tons", "tonnes",
]);

function normalizeUnit(unitName) {
  return String(unitName || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("id-ID");
}

export function quantityStep(unitName) {
  const unit = normalizeUnit(unitName);
  if (FINE_DECIMAL_UNITS.has(unit)) return "0.1";
  if (DECIMAL_UNITS.has(unit)) return "0.001";
  return "1";
}

export function isQuantityValid(value, unitName, { min = null } = {}) {
  const unitStep = quantityStep(unitName);
  const minimum = min ?? (unitStep === "1" ? "1" : "0.000001");
  if (!isDecimalValue(value, 6, { min: minimum })) return false;
  if (unitStep !== "1") return true;
  return /^\d+(?:\.0+)?$/.test(String(value).trim());
}

export function quantityInputAttributes(unitName, { positive = false } = {}) {
  const step = quantityStep(unitName);
  return {
    step,
    min: positive ? (step === "1" ? "1" : "0.000001") : "0",
    inputmode: step === "1" ? "numeric" : "decimal",
  };
}

export function quantityChange(value, unitName, direction) {
  const step = quantityStep(unitName);
  const delta = direction < 0 ? `-${step}` : step;
  const next = addDecimal(value, delta, 6);
  return compareDecimal(next, "0", 6) < 0 ? "0" : next;
}

export function compareQuantity(left, right) {
  return compareDecimal(left, right, 6);
}
