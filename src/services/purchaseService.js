import { supabase, isSupabaseConfigured } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

const PURCHASE_DETAILS = `
  id, supplier_id, reference_number, total_amount, status, payment_status, purchase_date, created_at,
  suppliers(name),
  purchase_items(
    id, product_id, quantity, purchase_price, subtotal,
    transaction_quantity, unit_name_snapshot, conversion_factor_snapshot,
    purchase_price_per_unit_snapshot, products(name)
  )
`;

export async function listRecentPurchases() {
  requireSupabase();
  const { data, error } = await supabase
    .from("purchases")
    .select(PURCHASE_DETAILS)
    .eq("status", "completed")
    .order("purchase_date", { ascending: false })
    .limit(50);
  if (error) throw error;
  return data;
}

export async function createPurchase({
  supplierId,
  referenceNumber,
  items,
  paymentStatus,
  dueDate,
  purchaseDate,
  requestId,
}) {
  requireSupabase();
  const { data, error } = await supabase.rpc("record_purchase_with_terms", {
    p_supplier_id: supplierId,
    p_reference_number: referenceNumber || null,
    p_items: items,
    p_payment_status: paymentStatus,
    p_due_date: dueDate || null,
    p_purchase_date: purchaseDate,
    p_request_id: requestId,
  });
  if (error) throw error;
  return data;
}
