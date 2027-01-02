import "server-only";
import { db, getTenantId } from "./client";
import { loadSupplierItems, type SupplierItemInfo } from "./supplierItems";

export interface DashboardKpis {
  revenueCents30d: number;
  orders30d: number;
  avgOrderValueCents: number;
  pendingOrders: number;
  fulfillingOrders: number;
  lowStockItems: number;
  currency: string;
}

const REVENUE_STATUSES = ["PAID", "FULFILLING", "FULFILLED", "DELIVERED"];

/** Live figures for the admin dashboard, all scoped to this tenant. */
export async function getDashboardKpis(): Promise<DashboardKpis> {
  const tenantId = await getTenantId();
  const supabase = db();
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [{ data: orders }, { count: pendingOrders }, { count: fulfillingOrders }, { data: productIds }, { data: settings }] = await Promise.all([
    supabase.from("orders").select("total, currency, status").eq("tenant_id", tenantId).gte("created_at", since),
    supabase.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "PENDING_PAYMENT"),
    supabase.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "FULFILLING"),
    // Archived products are out of the catalogue — their stock levels aren't a reorder signal.
    supabase.from("products").select("id").eq("tenant_id", tenantId).neq("status", "ARCHIVED"),
    supabase.from("tenant_settings").select("base_currency").eq("tenant_id", tenantId).maybeSingle(),
  ]);

  // Revenue is summed in the store's own currency only. Adding totals across currencies (this
  // store has paid orders in both USD and CNY) and labelling the sum with whichever came first
  // produced a meaningless figure.
  const currency = ((settings?.base_currency as string | undefined) ?? "USD").toUpperCase();
  const revenueOrders = (orders ?? []).filter((o) => REVENUE_STATUSES.includes(o.status as string) && (o.currency as string).toUpperCase() === currency);
  const revenueCents30d = revenueOrders.reduce((sum, o) => sum + (o.total as number), 0);

  let lowStockItems = 0;
  const ids = ((productIds ?? []) as { id: string }[]).map((p) => p.id);
  if (ids.length > 0) {
    const { data: variants } = await supabase.from("product_variants").select("id").in("product_id", ids);
    const variantIds = ((variants ?? []) as { id: string }[]).map((v) => v.id);
    if (variantIds.length > 0) {
      // PostgREST filters compare a column to a literal, not another column —
      // fetch both and compare in JS rather than reach for a DB view/RPC for this.
      const { data: inv } = await supabase.from("inventory_items").select("stock_on_hand, low_stock_threshold").in("variant_id", variantIds);
      lowStockItems = ((inv ?? []) as { stock_on_hand: number; low_stock_threshold: number }[]).filter(
        (i) => i.stock_on_hand <= i.low_stock_threshold,
      ).length;
    }
  }

  return {
    revenueCents30d,
    orders30d: revenueOrders.length,
    avgOrderValueCents: revenueOrders.length > 0 ? Math.round(revenueCents30d / revenueOrders.length) : 0,
    pendingOrders: pendingOrders ?? 0,
    fulfillingOrders: fulfillingOrders ?? 0,
    lowStockItems,
    currency,
  };
}

/** The jsonb snapshot checkout writes to orders.shipping_address — what was actually shipped to. */
export interface OrderAddress {
  fullName?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
  phone?: string | null;
}

export interface AdminOrderSummary {
  id: string;
  createdAt: string;
  status: string;
  fulfillmentStatus: string | null;
  totalCents: number;
  currency: string;
  customerEmail: string | null;
  customerName: string | null;
  customerPhone: string | null;
  shippingAddress: OrderAddress | null;
  itemCount: number;
  /** The items, with AliExpress links — filled in for the Orders list. */
  lines?: AdminOrderListLine[];
  trackingNumber: string | null;
  aliexpressOrderId: string | null;
  hasStockShortfall: boolean;
}

/**
 * Real orders, newest first. Everything a customer buys through Stripe checkout lands here as
 * PENDING_PAYMENT and becomes PAID only when Stripe's webhook confirms the money moved, so this
 * list is also how you spot payments that started but never completed.
 */
export interface AdminOrdersPage {
  orders: AdminOrderSummary[];
  /** True when there are more orders than `limit` — the list below was cut off, not the whole store's history. */
  truncated: boolean;
}

export async function getAdminOrders(limit = 200): Promise<AdminOrdersPage> {
  const tenantId = await getTenantId();
  const supabase = db();

  // Fetches one row past the limit purely to detect whether more exist — that row is trimmed
  // back off below and never appears in the result. Without this, a store that grows past the
  // cap has its oldest orders quietly vanish from the admin list with nothing on screen to say
  // any were left out.
  const { data, error } = await supabase
    .from("orders")
    .select(
      "id, created_at, status, fulfillment_status, total, currency, customer_id, shipping_address, tracking_number, aliexpress_order_id",
    )
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit + 1);
  if (error) throw new Error(`Could not load orders: ${error.message}`);
  const truncated = (data ?? []).length > limit;
  if (truncated) data!.length = limit;

  interface OrderRow {
    id: string;
    created_at: string;
    status: string;
    fulfillment_status: string | null;
    total: number;
    currency: string;
    customer_id: string | null;
    shipping_address: unknown;
    tracking_number: string | null;
    aliexpress_order_id: string | null;
  }
  const rows = (data ?? []) as OrderRow[];
  if (rows.length === 0) return { orders: [], truncated: false };

  const orderIds = rows.map((r) => r.id);
  const customerIds = [...new Set(rows.map((r) => r.customer_id).filter((id): id is string => Boolean(id)))];

  const [{ data: itemRows }, { data: customerRows }, { data: shortfallRows }] = await Promise.all([
    supabase.from("order_items").select("order_id, variant_id, title, quantity").in("order_id", orderIds),
    customerIds.length > 0
      ? supabase.from("customers").select("id, email, name, phone").in("id", customerIds)
      : Promise.resolve({ data: [] as { id: string; email: string; name: string | null; phone: string | null }[] }),
    supabase.from("fulfillment_logs").select("order_id").eq("event", "stock_shortfall").in("order_id", orderIds),
  ]);

  type ListItemRow = { order_id: string; variant_id: string | null; title: string; quantity: number };
  const listItems = (itemRows ?? []) as ListItemRow[];
  const supplierItems = await loadSupplierItems(supabase, listItems.map((i) => i.variant_id ?? ""));
  const itemsByOrder = new Map<string, number>();
  const linesByOrder = new Map<string, AdminOrderListLine[]>();
  for (const item of listItems) {
    itemsByOrder.set(item.order_id, (itemsByOrder.get(item.order_id) ?? 0) + item.quantity);
    const s = item.variant_id ? supplierItems.get(item.variant_id) : undefined;
    const lines = linesByOrder.get(item.order_id) ?? [];
    lines.push({
      title: item.title,
      quantity: item.quantity,
      options: s?.options.map((o) => `${o.name}: ${o.value}`).join(" · ") || null,
      aliexpressUrl: s?.aliexpressUrl ?? null,
    });
    linesByOrder.set(item.order_id, lines);
  }
  const customerById = new Map(
    ((customerRows ?? []) as { id: string; email: string; name: string | null; phone: string | null }[]).map((c) => [c.id, c]),
  );
  const shortfallOrderIds = new Set(((shortfallRows ?? []) as { order_id: string }[]).map((r) => r.order_id));

  const orders = rows.map((r) => {
    const customer = r.customer_id ? customerById.get(r.customer_id) : undefined;
    const address = (r.shipping_address ?? null) as OrderAddress | null;
    return {
      id: r.id,
      createdAt: r.created_at,
      status: r.status,
      fulfillmentStatus: r.fulfillment_status,
      totalCents: r.total,
      currency: r.currency,
      customerEmail: customer?.email ?? null,
      customerName: customer?.name ?? address?.fullName ?? null,
      customerPhone: customer?.phone ?? address?.phone ?? null,
      shippingAddress: address,
      itemCount: itemsByOrder.get(r.id) ?? 0,
      lines: linesByOrder.get(r.id) ?? [],
      trackingNumber: r.tracking_number,
      aliexpressOrderId: r.aliexpress_order_id,
      hasStockShortfall: shortfallOrderIds.has(r.id),
    };
  });
  return { orders, truncated };
}

/** One item in the Orders list: enough to order it on AliExpress without opening the order. */
export interface AdminOrderListLine {
  title: string;
  quantity: number;
  options: string | null;
  aliexpressUrl: string | null;
}

export interface AdminOrderItem {
  title: string;
  /** Where to buy it on AliExpress and which options to pick; null when the variant no longer exists. */
  supplier: SupplierItemInfo | null;
  sku: string | null;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export interface AdminOrderPayment {
  provider: string;
  providerRef: string;
  status: string;
  amountCents: number;
  createdAt: string;
}

export interface AdminOrderEvent {
  event: string;
  detail: unknown;
  supplierOrderId: string | null;
  createdAt: string;
}

export interface AdminOrderDetail extends AdminOrderSummary {
  subtotalCents: number;
  taxCents: number;
  shippingCents: number;
  discountCents: number;
  carrier: string | null;
  fulfilledAt: string | null;
  shippedAt: string | null;
  items: AdminOrderItem[];
  payments: AdminOrderPayment[];
  events: AdminOrderEvent[];
}

/** One order with everything an admin needs to act on it: what was bought, who by, what was paid, and what fulfillment has done since. */
export async function getAdminOrder(id: string): Promise<AdminOrderDetail | null> {
  const tenantId = await getTenantId();
  const supabase = db();

  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, created_at, status, fulfillment_status, subtotal, tax_total, shipping_total, discount_total, total, currency, " +
        "customer_id, shipping_address, tracking_number, carrier, aliexpress_order_id, fulfilled_at, shipped_at",
    )
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`Could not load order: ${error.message}`);
  if (!order) return null;

  interface OrderDetailRow {
    id: string;
    created_at: string;
    status: string;
    fulfillment_status: string | null;
    subtotal: number;
    tax_total: number;
    shipping_total: number;
    discount_total: number;
    total: number;
    currency: string;
    customer_id: string | null;
    shipping_address: unknown;
    tracking_number: string | null;
    carrier: string | null;
    aliexpress_order_id: string | null;
    fulfilled_at: string | null;
    shipped_at: string | null;
  }
  const row = order as unknown as OrderDetailRow;

  const [{ data: itemRows }, { data: paymentRows }, { data: eventRows }, { data: customer }] = await Promise.all([
    supabase.from("order_items").select("variant_id, title, sku, quantity, unit_price, line_total").eq("order_id", id),
    supabase.from("payments").select("provider, provider_ref, status, amount, created_at").eq("order_id", id).order("created_at"),
    supabase
      .from("fulfillment_logs")
      .select("event, detail, supplier_order_id, created_at")
      .eq("order_id", id)
      .order("created_at", { ascending: false }),
    row.customer_id
      ? supabase.from("customers").select("email, name, phone").eq("id", row.customer_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  type ItemRow = { variant_id: string | null; title: string; sku: string | null; quantity: number; unit_price: number; line_total: number };
  const itemList = (itemRows ?? []) as ItemRow[];
  const supplierItems = await loadSupplierItems(supabase, itemList.map((i) => i.variant_id ?? ""));
  const items = itemList.map((i) => ({
    title: i.title,
    supplier: (i.variant_id && supplierItems.get(i.variant_id)) || null,
    sku: i.sku,
    quantity: i.quantity,
    unitPriceCents: i.unit_price,
    lineTotalCents: i.line_total,
  }));
  const address = (row.shipping_address ?? null) as OrderAddress | null;
  const person = customer as unknown as { email: string; name: string | null; phone: string | null } | null;

  return {
    id: row.id,
    createdAt: row.created_at,
    status: row.status,
    fulfillmentStatus: row.fulfillment_status,
    subtotalCents: row.subtotal,
    taxCents: row.tax_total,
    shippingCents: row.shipping_total,
    discountCents: row.discount_total,
    totalCents: row.total,
    currency: row.currency,
    customerEmail: person?.email ?? null,
    customerName: person?.name ?? address?.fullName ?? null,
    customerPhone: person?.phone ?? address?.phone ?? null,
    shippingAddress: address,
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    trackingNumber: row.tracking_number,
    carrier: row.carrier,
    aliexpressOrderId: row.aliexpress_order_id,
    fulfilledAt: row.fulfilled_at,
    shippedAt: row.shipped_at,
    hasStockShortfall: ((eventRows ?? []) as { event: string }[]).some((e) => e.event === "stock_shortfall"),
    items,
    payments: ((paymentRows ?? []) as { provider: string; provider_ref: string; status: string; amount: number; created_at: string }[]).map(
      (p) => ({ provider: p.provider, providerRef: p.provider_ref, status: p.status, amountCents: p.amount, createdAt: p.created_at }),
    ),
    events: ((eventRows ?? []) as { event: string; detail: unknown; supplier_order_id: string | null; created_at: string }[]).map((e) => ({
      event: e.event,
      detail: e.detail,
      supplierOrderId: e.supplier_order_id,
      createdAt: e.created_at,
    })),
  };
}
