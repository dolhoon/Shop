import { supabase, isSupabaseConfigured } from "../config/supabase.js";

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Konfigurasi Supabase belum lengkap.");
  }
}

async function callReportRpc(name, params = {}) {
  requireSupabase();
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw error;
  return data;
}

export function getOwnerDashboard() {
  return callReportRpc("get_owner_dashboard");
}

export function getStaffOperationalDashboard() {
  return callReportRpc("get_staff_operational_dashboard");
}

export function getOwnerInventoryReport(page = 1, pageSize = 100) {
  return callReportRpc("get_owner_inventory_report", {
    p_page: page,
    p_page_size: pageSize,
  });
}

export function getOwnerProductAnalytics(from, to, page = 1, pageSize = 100) {
  return callReportRpc("get_owner_product_analytics", {
    p_from: from,
    p_to: to,
    p_page: page,
    p_page_size: pageSize,
  });
}

export function getOwnerSalesReport({
  from,
  to,
  paymentMethod = "all",
  search = "",
  page = 1,
  pageSize = 50,
}) {
  return callReportRpc("get_owner_sales_report", {
    p_from: from,
    p_to: to,
    p_payment_method: paymentMethod,
    p_search: search,
    p_page: page,
    p_page_size: pageSize,
  });
}

async function collectPages(fetchPage) {
  const firstPage = await fetchPage(1);
  const rows = [...(firstPage.rows || [])];
  for (let page = 2; page <= firstPage.total_pages; page += 1) {
    const result = await fetchPage(page);
    rows.push(...(result.rows || []));
  }
  return rows;
}

export function getAllSalesReport(filters) {
  return collectPages((page) => getOwnerSalesReport({
    ...filters,
    page,
    pageSize: 200,
  }));
}

export function getAllProductAnalytics(from, to) {
  return collectPages((page) => getOwnerProductAnalytics(from, to, page, 500));
}

export function getAllInventoryReport() {
  return collectPages((page) => getOwnerInventoryReport(page, 500));
}
