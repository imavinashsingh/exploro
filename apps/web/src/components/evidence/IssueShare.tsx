import type { EnvironmentId, QaScenario, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CopyIcon, DownloadIcon } from "lucide-react";
import { useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";

function useIssueFile(environmentId: EnvironmentId, threadId: ThreadId, path: string) {
  // Previews serve only media, so these text and ZIP files are asked for as attachments.
  const asset = useAssetUrlState(environmentId, {
    _tag: "media-file",
    threadId,
    path,
    disposition: "attachment",
  });
  return asset._tag === "Success" ? asset.url : null;
}

async function load(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The file could not be loaded (${response.status}).`);
  return response;
}

/** Copy a failure as GitHub or Jira text, or download its bundle. */
export function IssueShare(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly issue: NonNullable<QaScenario["issue"]>;
  readonly resultNumber: number;
}) {
  const gt = useGT();
  const { environmentId, threadId, issue } = props;
  const github = useIssueFile(environmentId, threadId, issue.githubPath);
  const jira = useIssueFile(environmentId, threadId, issue.jiraPath);
  const zip = useIssueFile(environmentId, threadId, issue.zipPath);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState<"github" | "jira" | null>(null);
  const { copyToClipboard } = useCopyToClipboard({ onError: () => setFailed(true) });

  const run = (task: () => Promise<void>) => {
    setFailed(false);
    void task().catch(() => setFailed(true));
  };
  const copy = (format: "github" | "jira", url: string) =>
    run(async () => {
      copyToClipboard(await (await load(url)).text());
      setCopied(format);
    });
  const download = (url: string) =>
    run(async () => {
      // A blob download keeps the desktop app from opening an external browser.
      const blobUrl = URL.createObjectURL(await (await load(url)).blob());
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = `issue-${props.resultNumber}.zip`;
      anchor.click();
    });

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={github === null}
          onClick={() => github && copy("github", github)}
        >
          <CopyIcon aria-hidden />
          {copied === "github" ? <T>Copied</T> : <T>Copy GitHub text</T>}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={jira === null}
          title={gt("Jira Server / Data Center markup")}
          onClick={() => jira && copy("jira", jira)}
        >
          <CopyIcon aria-hidden />
          {copied === "jira" ? <T>Copied</T> : <T>Copy Jira text</T>}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={zip === null}
          onClick={() => zip && download(zip)}
        >
          <DownloadIcon aria-hidden />
          <T>Download bundle</T>
        </Button>
      </div>
      <p className="m-0 text-2xs text-muted-foreground">
        <T>
          Jira text uses Jira Server / Data Center markup. Screenshots can show private data, so
          check before sharing.
        </T>
      </p>
      {failed ? (
        <p className="m-0 text-2xs text-destructive-foreground" role="alert">
          <T>Could not load the issue files. Try again.</T>
        </p>
      ) : null}
    </div>
  );
}
