import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { buildBugReportZip } from "./bugReportZip.logic";

const respond = (response: Response) => () => Promise.resolve(response);

describe("buildBugReportZip", () => {
  it("holds the report as edited and the screenshot under the name the report asks for", async () => {
    const bytes = await buildBugReportZip(
      "## Edited report\n",
      { path: "C:\\qa-runs\\run\\evidence\\01-coupon.png", url: "https://server/asset" },
      respond(new Response(new Uint8Array([1, 2, 3]))),
    );
    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files).sort()).toEqual(["01-coupon.png", "bug-report.md"]);
    expect(await zip.file("bug-report.md")!.async("string")).toBe("## Edited report\n");
    expect([...(await zip.file("01-coupon.png")!.async("uint8array"))]).toEqual([1, 2, 3]);
  });

  it("fails rather than leave out a screenshot it could not read", async () => {
    await expect(
      buildBugReportZip(
        "report",
        { path: "01-coupon.png", url: "https://server/asset" },
        respond(new Response(null, { status: 404 })),
      ),
    ).rejects.toThrow("404");
  });
});
