import { supabase, isSupabaseConfigured } from "../config/supabase.js";

const IMAGE_BUCKET = "product-images";
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const IMAGE_EXTENSIONS = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
});

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function listProducts() {
  requireSupabase();
  const { data, error } = await supabase
    .from("products")
    .select(
      "id, name, barcode, category_id, unit, selling_price, stock, minimum_stock, description, image_path, is_active, profit_method, target_profit_rate, created_at, updated_at, categories(id, name), product_units(id, name, conversion_factor, selling_price, is_base)",
    )
    .order("name", { ascending: true });

  if (error) throw error;

  return data.map((product) => ({
    ...product,
    image_url: product.image_path
      ? supabase.storage.from(IMAGE_BUCKET).getPublicUrl(product.image_path).data.publicUrl
      : null,
  }));
}

export async function getProfitDefaults() {
  requireSupabase();
  const { data, error } = await supabase
    .from("store_settings")
    .select("default_profit_method, default_profit_rate")
    .eq("id", 1)
    .single();

  if (error) throw error;
  return {
    method: data.default_profit_method,
    rate: data.default_profit_rate,
  };
}

export async function listProductCosts() {
  requireSupabase();
  const { data, error } = await supabase.rpc("get_product_costs");
  if (error) throw error;
  return data;
}

export async function updateProfitDefaults(method, rate) {
  requireSupabase();
  const { data, error } = await supabase.rpc("update_profit_defaults", {
    p_profit_method: method,
    p_target_profit_rate: String(rate),
  });
  if (error) throw error;
  return data;
}

export async function saveProductPricing(productId, {
  baseUnit,
  useDefaultTarget,
  method,
  rate,
  units,
}) {
  requireSupabase();
  const { error } = await supabase.rpc("save_product_pricing", {
    p_product_id: productId,
    p_base_unit: baseUnit,
    p_use_default_target: useDefaultTarget,
    p_profit_method: method,
    p_target_profit_rate: rate === "" ? null : String(rate),
    p_units: units.map((unit) => ({
      name: unit.name,
      conversion_factor: String(unit.conversion_factor),
      selling_price: String(unit.selling_price),
      is_base: Boolean(unit.is_base),
    })),
  });
  if (error) throw error;
}

export async function createProduct(product) {
  requireSupabase();
  const { data, error } = await supabase
    .from("products")
    .insert(product)
    .select("id, name, image_path")
    .single();

  if (error) throw error;
  return data;
}

export async function updateProduct(productId, changes) {
  requireSupabase();
  const { data, error } = await supabase
    .from("products")
    .update(changes)
    .eq("id", productId)
    .select("id, name, image_path")
    .single();

  if (error) throw error;
  return data;
}

export async function setProductActive(productId, isActive) {
  return updateProduct(productId, { is_active: isActive });
}

export async function uploadProductImage(productId, file) {
  requireSupabase();
  const extension = IMAGE_EXTENSIONS[file?.type];
  if (!extension) {
    throw new Error("Format gambar harus JPEG, PNG, atau WebP.");
  }
  if (file.size > MAX_IMAGE_SIZE) {
    throw new Error("Ukuran gambar maksimal 5 MB.");
  }

  const path = `products/${productId}/${crypto.randomUUID()}.${extension}`;
  const { error: uploadError } = await supabase.storage
    .from(IMAGE_BUCKET)
    .upload(path, file, {
      contentType: file.type,
      cacheControl: "3600",
      upsert: false,
    });

  if (uploadError) throw uploadError;

  const { data, error: updateError } = await supabase
    .from("products")
    .update({ image_path: path })
    .eq("id", productId)
    .select("id, image_path")
    .single();

  if (updateError) throw updateError;

  return {
    ...data,
    image_url: supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path).data.publicUrl,
  };
}
