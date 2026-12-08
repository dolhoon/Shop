function batchIdentity(batchNumber) {
  const original = String(batchNumber || "").trim();
  const adjustmentMatch = /^ADJ-([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(original);
  const uuidMatch = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i.exec(original);
  const generated = adjustmentMatch || uuidMatch;
  return {
    original,
    prefix: adjustmentMatch ? "ADJ" : "ID",
    token: generated ? generated[1].replace(/-/g, "").toUpperCase() : "",
  };
}

export function getBatchLabels(items) {
  const identities = items.map((item) => ({
    ...batchIdentity(item.batch_number),
    scope: String(item.product_id || item.product_name || ""),
  }));

  return identities.map((identity, index) => {
    if (!identity.token) return identity.original || "Nomor batch tidak tersedia";

    let length = Math.min(8, identity.token.length);
    while (length < identity.token.length && identities.some((other, otherIndex) =>
      otherIndex !== index &&
      other.prefix === identity.prefix &&
      other.scope === identity.scope &&
      other.token &&
      other.token.slice(0, length) === identity.token.slice(0, length))) {
      length = Math.min(length + 2, identity.token.length);
    }

    return `${identity.prefix}-${identity.token.slice(0, length)}`;
  });
}

export function batchLabelTitle(batchNumber) {
  const original = String(batchNumber || "").trim();
  return original ? `Nomor batch lengkap: ${original}` : "Nomor batch tidak tercatat";
}
