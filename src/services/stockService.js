import { isSupabaseConfigured, supabase } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function listStockProducts() {
  requireSupabase();
  const { data, error } = await supabase
    .from("products")
    .select("id, name, barcode, unit, stock, minimum_stock, is_active, product_units(id, name, conversion_factor, is_base)")
    .order("name", { ascending: true });

  if (error) throw error;
  return data;
}

export async function listRecentStockMovements(limit = 50) {
  requireSupabase();
  const { data, error } = await supabase
    .from("stock_movements")
    .select("id, product_id, movement_type, quantity_change, previous_stock, new_stock, notes, created_at, transaction_quantity, unit_name_snapshot, conversion_factor_snapshot")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data;
}

export async function adjustStock(productId, unitId, countedQuantity, reason, requestId) {
  requireSupabase();
  const { data, error } = await supabase.rpc("adjust_stock_in_unit_safe", {
    p_product_id: productId,
    p_unit_id: unitId,
    p_counted_quantity: String(countedQuantity),
    p_reason: reason.trim(),
    p_request_id: requestId,
  });

  if (error) throw error;
  return data;
}
