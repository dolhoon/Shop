import { isSupabaseConfigured, supabase } from "../config/supabase.js";

export async function manageAccounts(action) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }

  const { data, error } = await supabase.functions.invoke("manage-users", {
    body: action,
  });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}
