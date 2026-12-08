import { supabase, isSupabaseConfigured } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

function saleErrorMessage(error) {
  const message = error?.message || "";
  if (/exceeds available stock|exceeds unexpired batch stock|available batch stock/i.test(message)) {
    return "Stok berubah atau tidak mencukupi. Periksa jumlah barang di keranjang.";
  }
  if (/price changed/i.test(message)) {
    return "Harga produk berubah. Muat ulang daftar dan periksa keranjang.";
  }
  if (/cash received is less/i.test(message)) {
    return "Uang diterima kurang dari total pembayaran.";
  }
  if (/discount cannot exceed subtotal/i.test(message)) {
    return "Diskon tidak boleh melebihi subtotal.";
  }
  if (/product not found or inactive/i.test(message)) {
    return "Ada produk yang sudah tidak aktif. Periksa kembali keranjang.";
  }
  if (/product stock and batch quantities are inconsistent/i.test(message)) {
    return "Data stok produk dan batch tidak sinkron. Hubungi Owner sebelum mencoba lagi.";
  }
  if (/expired|unexpired batch stock|available batch stock/i.test(message)) {
    return "Jumlah stok yang belum kedaluwarsa tidak mencukupi.";
  }
  if (/authentication required/i.test(message)) {
    return "Sesi login tidak valid. Silakan masuk kembali.";
  }
  return message ? `Transaksi gagal: ${message}` : "Transaksi gagal disimpan.";
}

export async function recordSale({
  items,
  paymentMethod,
  discountType,
  discountValue,
  cashReceived,
  customerName,
  dueDate,
  requestId,
}) {
  requireSupabase();
  const saleItems = items.map((item, index) => ({
      product_id: item.productId,
      unit_id: item.unitId,
      quantity: String(item.quantity),
      expected_selling_price: String(item.expectedPrice),
      line_number: index + 1,
  }));
  const request = paymentMethod === "credit"
    ? supabase.rpc("record_credit_sale", {
      p_reference_number: null,
      p_customer_name: customerName,
      p_items: saleItems,
      p_discount_type: discountType,
      p_discount_value: String(discountValue),
      p_due_date: dueDate || null,
      p_request_id: requestId,
    })
    : supabase.rpc("record_sale", {
      p_reference_number: null,
      p_payment_method: paymentMethod,
      p_items: saleItems,
      p_discount_type: discountType,
      p_discount_value: String(discountValue),
      p_cash_received: cashReceived === null ? null : String(cashReceived),
    });
  const { data, error } = await request;

  if (error) {
    const mappedError = new Error(saleErrorMessage(error));
    mappedError.cause = error;
    throw mappedError;
  }
  return data;
}
