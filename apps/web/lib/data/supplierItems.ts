import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aliexpressProductUrl } from "../aliexpressOrderUrl";
import { isDisplayableImageUrl } from "../import/imageUrls";

/** What someone ordering an item by hand on AliExpress needs: where it is and exactly which option to pick. */
export interface SupplierItemInfo {
  productId: string;
  /** The supplier's product page, when the item comes from AliExpress. */
  aliexpressUrl: string | null;
  aliexpressProductId: string | null;
  aliexpressSkuId: string | null;
  /** The options to select on AliExpress, e.g. Color: GN1, Size: S. */
  options: { name: string; value: string }[];
  imageUrl: string | null;
}

interface VariantRow {
  id: string;
  product_id: string;
  title: string | null;
  supplier: string | null;
  supplier_product_id: string | null;
  supplier_sku_id: string | null;
  image_url: string | null;
  option1_name: string | null;
  option1_value: string | null;
  option2_name: string | null;
  option2_value: string | null;
  option3_name: string | null;
  option3_value: string | null;
}

/** `.in()` becomes a query-string filter, so long id lists are fetched in slices. */
async function inChunks<T>(ids: string[], fetchSlice: (slice: string[]) => PromiseLike<{ data: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await fetchSlice(ids.slice(i, i + 150));
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/** Keyed by variant id. Variants that no longer exist are simply absent. */
export async function loadSupplierItems(supabase: SupabaseClient, variantIds: string[]): Promise<Map<string, SupplierItemInfo>> {
  const result = new Map<string, SupplierItemInfo>();
  const ids = [...new Set(variantIds.filter(Boolean))];
  if (ids.length === 0) return result;

  const variants = await inChunks<VariantRow>(ids, (slice) =>
    supabase
      .from("product_variants")
      .select("id, product_id, title, supplier, supplier_product_id, supplier_sku_id, image_url, option1_name, option1_value, option2_name, option2_value, option3_name, option3_value")
      .in("id", slice),
  );

  // The product's first photo stands in for variants without a colour photo of their own.
  const media = await inChunks<{ product_id: string; url: string }>([...new Set(variants.map((v) => v.product_id))], (slice) =>
    supabase.from("product_media").select("product_id, url, position").in("product_id", slice).order("position"),
  );
  const firstImage = new Map<string, string>();
  for (const m of media) {
    if (!firstImage.has(m.product_id) && isDisplayableImageUrl(m.url)) firstImage.set(m.product_id, m.url);
  }

  for (const v of variants) {
    const options = (
      [
        [v.option1_name, v.option1_value],
        [v.option2_name, v.option2_value],
        [v.option3_name, v.option3_value],
      ] as const
    )
      .filter(([, value]) => Boolean(value))
      .map(([name, value]) => ({ name: name ?? "Option", value: value as string }));
    // Some imports kept no named options, only the variant's name ("black / One Size") — show that.
    if (options.length === 0 && v.title?.trim()) options.push({ name: "Option", value: v.title.trim() });
    result.set(v.id, {
      productId: v.product_id,
      aliexpressUrl: aliexpressProductUrl(v.supplier_product_id),
      aliexpressProductId: v.supplier_product_id,
      aliexpressSkuId: v.supplier_sku_id,
      options,
      imageUrl: v.image_url && isDisplayableImageUrl(v.image_url) ? v.image_url : (firstImage.get(v.product_id) ?? null),
    });
  }
  return result;
}
