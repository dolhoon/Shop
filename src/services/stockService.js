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
    .select("id, name, barcode, unit, stock, minimum_stock, is_active")
    .order("name", { ascending: true });

  if (error) throw error;
  return data;
}

export async function listRecentStockMovements(limit = 50) {
  requireSupabase();
  const { data, error } = await supabase
    .from("stock_movements")
    .select("id, product_id, movement_type, quantity_change, previous_stock, new_stock, notes, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data;
}

export async function adjustStock(productId, correctedQuantity, reason) {
  requireSupabase();
  const { data, error } = await supabase.rpc("adjust_stock_safe", {
    p_product_id: productId,
    p_corrected_quantity: String(correctedQuantity),
    p_reason: reason.trim(),
  });

  if (error) throw error;
  return data;
}
