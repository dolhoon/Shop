import { isSupabaseConfigured, supabase } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function recordInternalUsage({ productId, unitId, quantity, usageDate, note, requestId }) {
  requireSupabase();
  const { data, error } = await supabase.rpc("record_internal_usage", {
    p_product_id: productId,
    p_unit_id: unitId || null,
    p_quantity: String(quantity),
    p_usage_date: usageDate,
    p_note: note.trim(),
    p_request_id: requestId,
  });
  if (error) throw error;
  return data;
}

export async function listInternalUsages({ from = null, to = null, productId = null } = {}) {
  requireSupabase();
  const { data, error } = await supabase.rpc("list_internal_usages", {
    p_from: from,
    p_to: to,
    p_product_id: productId,
    p_limit: 200,
  });
  if (error) throw error;
  return data;
}
