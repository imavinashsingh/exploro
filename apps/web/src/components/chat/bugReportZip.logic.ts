/** One failed result to attach to an issue: the report as the user edited it, and its screenshot. */
export async function buildBugReportZip(
  markdown: string,
  screenshot: { readonly path: string; readonly url: string } | null,
  load: (url: string) => Promise<Response> = (url) => fetch(url),
) {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  zip.file("bug-report.md", markdown);
  if (screenshot !== null) {
    const response = await load(screenshot.url);
    if (!response.ok) throw new Error(`The screenshot could not be loaded (${response.status}).`);
    zip.file(screenshot.path.split(/[\\/]/).at(-1)!, await response.arrayBuffer());
  }
  return zip.generateAsync({ type: "uint8array" });
}
