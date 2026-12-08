import { supabase, isSupabaseConfigured } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function listSuppliers({ includeArchived = false } = {}) {
  requireSupabase();
  let query = supabase
    .from("suppliers")
    .select("id, name, contact_person, phone, address, notes, is_active, created_at")
    .order("name", { ascending: true });

  if (!includeArchived) query = query.eq("is_active", true);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function createSupplier(supplier) {
  requireSupabase();
  const { data, error } = await supabase
    .from("suppliers")
    .insert(supplier)
    .select("id, name, contact_person, phone, address, notes, is_active, created_at")
    .single();
  if (error) throw error;
  return data;
}

export async function updateSupplier(supplierId, changes) {
  requireSupabase();
  const { data, error } = await supabase
    .from("suppliers")
    .update(changes)
    .eq("id", supplierId)
    .select("id, name, contact_person, phone, address, notes, is_active, created_at")
    .single();
  if (error) throw error;
  return data;
}

export async function listSupplierPurchases(supplierId, startDate = "", endDate = "") {
  requireSupabase();
  let query = supabase
    .from("purchases")
    .select(`
      id, reference_number, total_amount, status, purchase_date, created_at,
      purchase_items(
        id, product_id, quantity, purchase_price, subtotal,
        transaction_quantity, unit_name_snapshot, conversion_factor_snapshot,
        purchase_price_per_unit_snapshot, products(name)
      )
    `)
    .eq("supplier_id", supplierId)
    .eq("status", "completed")
    .order("purchase_date", { ascending: false });

  if (startDate) query = query.gte("purchase_date", startDate);
  if (endDate) query = query.lte("purchase_date", endDate);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
