import { isSupabaseConfigured, supabase } from "../config/supabase.js";

const IMAGE_BUCKET = "product-images";
const MAX_LOGO_SIZE = 5 * 1024 * 1024;
const LOGO_EXTENSIONS = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
});

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

async function callSettingsRpc(name, params = {}) {
  requireSupabase();
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw error;
  return data;
}

export function getStorePreferences() {
  return callSettingsRpc("get_store_preferences");
}

export function getReceiptPreferences() {
  return callSettingsRpc("get_receipt_preferences");
}

export function getOperationalPreferences() {
  return callSettingsRpc("get_operational_preferences");
}

export function updateStorePreferences(preferences) {
  return callSettingsRpc("update_store_preferences", {
    p_preferences: preferences,
  });
}

export function getStoreLogoUrl(path) {
  requireSupabase();
  if (!path) return null;
  return supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

export async function uploadStoreLogo(file) {
  requireSupabase();
  const extension = LOGO_EXTENSIONS[file?.type];
  if (!extension) throw new Error("Logo harus berupa JPEG, PNG, atau WebP.");
  if (file.size > MAX_LOGO_SIZE) throw new Error("Ukuran logo maksimal 5 MB.");

  const path = `store-logo/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, file, {
    contentType: file.type,
    cacheControl: "3600",
    upsert: false,
  });
  if (error) throw error;
  return path;
}

export async function removeStoreLogo(path) {
  if (!path) return;
  requireSupabase();
  const { error } = await supabase.storage.from(IMAGE_BUCKET).remove([path]);
  if (error) throw error;
}
