import { supabase, isSupabaseConfigured } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function listCategories() {
  requireSupabase();
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, description, created_at")
    .order("name", { ascending: true });

  if (error) throw error;
  return data;
}

export async function createCategory(category) {
  requireSupabase();
  const { data, error } = await supabase
    .from("categories")
    .insert(category)
    .select("id, name, description, created_at")
    .single();

  if (error) throw error;
  return data;
}

export async function updateCategory(categoryId, changes) {
  requireSupabase();
  const { data, error } = await supabase
    .from("categories")
    .update(changes)
    .eq("id", categoryId)
    .select("id, name, description, created_at")
    .single();

  if (error) throw error;
  return data;
}

export async function deleteCategory(categoryId) {
  requireSupabase();

  const { error } = await supabase.rpc("delete_category", {
    p_category_id: categoryId,
  });
  if (error) throw error;
}
