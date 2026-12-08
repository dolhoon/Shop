import { isSupabaseConfigured, supabase } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

async function callRpc(name, params) {
  requireSupabase();
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw error;
  return data;
}

export function listDebtEntries(filters = {}) {
  return callRpc("list_debt_entries", {
    p_direction: filters.direction || "all",
    p_status: filters.status || "all",
    p_search: filters.search || "",
    p_from: filters.from || null,
    p_to: filters.to || null,
    p_limit: 500,
  });
}

export function getDebtEntry(debtId) {
  return callRpc("get_debt_entry", { p_debt_id: debtId });
}

export function saveDebtEntry(entry) {
  return callRpc("save_debt_entry", {
    p_debt_id: entry.id || null,
    p_direction: entry.direction,
    p_party_name: entry.partyName,
    p_description: entry.description,
    p_initial_amount: String(entry.initialAmount),
    p_transaction_date: entry.transactionDate,
    p_due_date: entry.dueDate || null,
    p_note: entry.note,
    p_source_kind: entry.sourceKind,
    p_request_id: entry.requestId || null,
  });
}

export function addDebtPayment({ debtId, amount, paymentDate, note, requestId = crypto.randomUUID() }) {
  return callRpc("add_debt_payment", {
    p_debt_id: debtId,
    p_amount: String(amount),
    p_payment_date: paymentDate,
    p_note: note,
    p_request_id: requestId,
  });
}

export function getOwnerPhase9Dashboard(from, to) {
  return callRpc("get_owner_phase9_dashboard", { p_from: from, p_to: to });
}

export function getOwnerPhase9Report(from, to) {
  return callRpc("get_owner_phase9_report", { p_from: from, p_to: to });
}
