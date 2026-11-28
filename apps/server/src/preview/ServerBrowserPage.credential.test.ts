import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vite-plus/test";

import * as ServerBrowserPage from "./ServerBrowserPage.ts";

/** A page whose one field sits in a frame at `frameUrl`. */
const pageWithField = (frameUrl: string, inputType: string) => {
  const fill = vi.fn(async () => {});
  const element = {
    ownerFrame: async () => ({ url: () => frameUrl }),
    getAttribute: async () => inputType,
    fill,
    dispose: async () => {},
  };
  const page = { locator: () => ({ elementHandle: async () => element }) } as unknown as Page;
  return { page, fill };
};

const input = {
  text: "pa55-word!",
  locator: "internal:label=Password",
  allowedOrigins: ["https://shop.test"],
  passwordOnly: true,
};

describe("typeCredential", () => {
  it("types into a password field on an allowed site", async () => {
    const { page, fill } = pageWithField("https://shop.test/login", "password");
    await expect(ServerBrowserPage.typeCredential(page, input)).resolves.toEqual({
      origin: "https://shop.test",
      password: true,
    });
    expect(fill).toHaveBeenCalledOnce();
  });

  it.each([
    ["another site", "https://evil.test/login", "password", "not allowed on https://evil.test"],
    ["a look-alike site", "https://shop.test.evil.test/", "password", "not allowed on"],
    ["a frame with no site", "about:blank", "password", "could not be told"],
    ["a visible field", "https://shop.test/search", "text", "not a password field"],
  ])("types nothing on %s", async (_case, frameUrl, inputType, message) => {
    const { page, fill } = pageWithField(frameUrl, inputType);
    await expect(ServerBrowserPage.typeCredential(page, input)).rejects.toThrow(message);
    expect(fill).not.toHaveBeenCalled();
  });
});
