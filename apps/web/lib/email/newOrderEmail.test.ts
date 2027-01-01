import { describe, expect, it, vi } from "vitest";
import { ResendEmailProvider } from "@trend/core";

async function render(data: Record<string, unknown>) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "e1" }), { status: 200 }));
  await new ResendEmailProvider("key", "Store <orders@example.com>", fetchImpl as unknown as typeof fetch).sendTransactionalEmail({
    to: "owner@example.com",
    templateKey: "new-order",
    data,
  });
  const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
  return JSON.parse(String(calls[0][1].body)) as { subject: string; html: string };
}

describe("new-order email", () => {
  it("links each item to AliExpress with the options to pick", async () => {
    const { subject, html } = await render({
      orderReference: "AB12CD34",
      total: "$49.95",
      placementNote: "Not placed with AliExpress automatically.",
      adminUrl: "https://www.shopmiramuse.com/admin/orders/x",
      address: ["Jane Doe", "1 Beach Rd", "Phone: 0400 000 000"],
      items: [{ name: "Bikini", quantity: 2, options: "Color: GN1 · Size: S", aliexpressUrl: "https://www.aliexpress.com/item/1005013495229009.html", imageUrl: null }],
    });
    expect(subject).toBe("New order AB12CD34");
    expect(html).toContain('<a href="https://www.aliexpress.com/item/1005013495229009.html">Open on AliExpress</a>');
    expect(html).toContain("Color: GN1 · Size: S");
    expect(html).toContain("2 × Bikini");
    expect(html).toContain("Jane Doe<br>1 Beach Rd");
  });

  it("escapes supplier text and drops non-http links", async () => {
    const { html } = await render({
      items: [{ name: "<script>x</script>", quantity: 1, aliexpressUrl: "javascript:alert(1)" }],
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Not an AliExpress item");
  });
});
