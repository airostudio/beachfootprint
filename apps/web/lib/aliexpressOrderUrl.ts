/**
 * Where to view a placed order on AliExpress.
 *
 * The order lives in whichever AliExpress account the dropship engine placed it under, so this
 * link only resolves for someone signed into that account — it is a shortcut for the operator,
 * not something to show a customer.
 */
export function aliexpressOrderUrl(aliexpressOrderId: string): string {
  return `https://trade.aliexpress.com/order_detail.htm?orderId=${encodeURIComponent(aliexpressOrderId)}`;
}

/**
 * The supplier's product page on AliExpress, to order an item by hand. Null unless the id is an
 * AliExpress product id (digits only), so a bad value can't become an arbitrary link.
 */
export function aliexpressProductUrl(aliexpressProductId: string | null | undefined): string | null {
  const id = aliexpressProductId?.trim();
  return id && /^\d{6,20}$/.test(id) ? `https://www.aliexpress.com/item/${id}.html` : null;
}
