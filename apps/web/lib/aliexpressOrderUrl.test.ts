import { describe, expect, it } from "vitest";
import { aliexpressProductUrl } from "./aliexpressOrderUrl";

describe("aliexpressProductUrl", () => {
  it("links to the supplier's product page", () => {
    expect(aliexpressProductUrl("1005013495229009")).toBe("https://www.aliexpress.com/item/1005013495229009.html");
  });

  it("refuses anything that isn't an AliExpress product id", () => {
    expect(aliexpressProductUrl(null)).toBeNull();
    expect(aliexpressProductUrl("")).toBeNull();
    expect(aliexpressProductUrl("abc")).toBeNull();
    expect(aliexpressProductUrl("123/../evil")).toBeNull();
  });
});
