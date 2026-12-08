import { supabase, isSupabaseConfigured } from "../config/supabase.js";

export function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

export async function getSession() {
  requireSupabase();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function getProfile() {
  requireSupabase();
  const { data: sessionData, error: sessionError } =
    await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!sessionData.session) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("id, full_name, role, created_at")
    .eq("id", sessionData.session.user.id)
    .single();

  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  requireSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw error;
  return data.session;
}

export async function signOut() {
  requireSupabase();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}
