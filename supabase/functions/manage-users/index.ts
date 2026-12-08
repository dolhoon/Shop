import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function isActive(user: { banned_until?: string | null }): boolean {
  return !user.banned_until || Date.parse(user.banned_until) <= Date.now();
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return response(405, { error: "Metode permintaan tidak didukung." });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization) return response(401, { error: "Silakan masuk kembali." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("manage-users is missing required Supabase environment variables");
    return response(500, { error: "Pengaturan layanan akun belum lengkap." });
  }

  try {
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const bearerToken = authorization.replace(/^Bearer\s+/i, "");
    const { data: userData, error: userError } = await callerClient.auth.getUser(bearerToken);
    if (userError || !userData.user) {
      return response(401, { error: "Sesi tidak valid. Silakan masuk kembali." });
    }

    const { data: callerProfile, error: profileError } = await callerClient
      .from("profiles")
      .select("role")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (profileError) {
      console.error("Unable to verify manage-users caller profile", profileError);
      return response(500, { error: "Hak akses akun tidak dapat diverifikasi." });
    }
    if (callerProfile?.role !== "owner") {
      return response(403, { error: "Hanya Owner yang dapat mengelola akun." });
    }

    let body: Record<string, unknown>;
    try {
      const payload: unknown = await request.json();
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return response(400, { error: "Isi permintaan tidak valid." });
      }
      body = payload as Record<string, unknown>;
    } catch {
      return response(400, { error: "Isi permintaan tidak valid." });
    }
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const action = body.action;

    if (action === "list") {
      const users = [];
      for (let page = 1; ; page += 1) {
        const { data, error } = await adminClient.auth.admin.listUsers({
          page,
          perPage: 200,
        });
        if (error) {
          console.error("Unable to list Auth users", error);
          return response(500, { error: "Daftar pengguna tidak dapat dimuat." });
        }
        users.push(...data.users);
        if (data.users.length < 200) break;
      }

      const ids = users.map((user) => user.id);
      if (!ids.length) return response(200, { users: [] });
      const { data: profiles, error: profilesError } = await adminClient
        .from("profiles")
        .select("id, full_name, role")
        .in("id", ids);
      if (profilesError) {
        console.error("Unable to load account profiles", profilesError);
        return response(500, { error: "Informasi profil pengguna tidak dapat dimuat." });
      }
      const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
      if (users.some((user) => !profilesById.has(user.id))) {
        return response(500, { error: "Sebagian pengguna belum memiliki profil yang valid." });
      }

      return response(200, {
        users: users.map((user) => {
          const profile = profilesById.get(user.id)!;
          return {
            id: user.id,
            email: user.email || "",
            full_name: profile.full_name,
            role: profile.role,
            created_at: user.created_at,
            last_sign_in_at: user.last_sign_in_at,
            is_active: isActive(user),
          };
        }),
      });
    }

    if (action === "invite") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const fullName = typeof body.full_name === "string" ? body.full_name.trim() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !fullName || fullName.length > 160) {
        return response(400, { error: "Masukkan email dan nama staff yang valid." });
      }
      const { data, error } = await adminClient.auth.admin.inviteUserByEmail(email, {
        data: { full_name: fullName },
      });
      if (error) {
        console.error("Unable to invite staff account", error);
        return response(400, { error: "Undangan tidak dapat dikirim. Periksa email dan pengaturan email Supabase." });
      }
      return response(200, {
        user: { id: data.user.id, email: data.user.email || email, full_name: fullName },
      });
    }

    if (action === "set-role") {
      const userId = typeof body.user_id === "string" ? body.user_id : "";
      const role = body.role;
      if (!userId || !["owner", "staff"].includes(String(role))) {
        return response(400, { error: "Pengguna atau role tidak valid." });
      }
      const { data, error } = await callerClient.rpc("update_user_role", {
        p_user_id: userId,
        p_role: role,
      });
      if (error) {
        return response(400, { error: error.message || "Role tidak dapat diperbarui." });
      }
      return response(200, { user_id: data.id, role: data.role });
    }

    if (action === "set-active") {
      const userId = typeof body.user_id === "string" ? body.user_id : "";
      const active = body.is_active;
      if (!userId || typeof active !== "boolean") {
        return response(400, { error: "Pengguna atau status akun tidak valid." });
      }
      if (userId === userData.user.id) {
        return response(400, { error: "Akun Owner yang sedang digunakan tidak dapat dinonaktifkan." });
      }
      const { data: target, error: targetError } = await adminClient
        .from("profiles")
        .select("role")
        .eq("id", userId)
        .maybeSingle();
      if (targetError) {
        console.error("Unable to verify target account role", targetError);
        return response(500, { error: "Role pengguna tidak dapat diverifikasi." });
      }
      if (!target) return response(404, { error: "Pengguna tidak ditemukan." });
      if (target.role === "owner") {
        return response(400, { error: "Akun Owner tidak dinonaktifkan melalui halaman ini." });
      }
      const { error } = await adminClient.auth.admin.updateUserById(userId, {
        ban_duration: active ? "none" : "876000h",
      });
      if (error) {
        console.error("Unable to update Auth account status", error);
        return response(400, { error: "Status akun tidak dapat diperbarui." });
      }
      return response(200, { user_id: userId, is_active: active });
    }

    return response(400, { error: "Aksi pengelolaan akun tidak dikenal." });
  } catch (error) {
    console.error("Unexpected manage-users request failure", error);
    return response(500, { error: "Layanan pengelolaan akun gagal memproses permintaan." });
  }
});
