import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, QaBugReport, QaRun, QaScenario, ThreadId } from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { CopyIcon, DownloadIcon, ImageIcon, TriangleAlertIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { buildBugReportZip } from "./bugReportZip.logic";

type Preview =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly report: QaBugReport; readonly text: string };

function Screenshot(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly path: string;
  readonly alt: string;
}) {
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "media-file",
    threadId: props.threadId,
    path: props.path,
  });
  return asset._tag === "Success" ? (
    <img src={asset.url} alt={props.alt} className="block w-full rounded-md border" />
  ) : null;
}

/** Mounted only once the preview is ready, so a closed dialog asks for no screenshot. */
function DownloadZipButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly markdown: string;
  readonly screenshotPath: string;
  readonly fileName: string;
}) {
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "media-file",
    threadId: props.threadId,
    path: props.screenshotPath,
  });
  const url = asset._tag === "Success" ? asset.url : null;
  const [status, setStatus] = useState<"idle" | "saving" | "failed">("idle");

  const download = async (screenshotUrl: string) => {
    setStatus("saving");
    try {
      const bytes = await buildBugReportZip(props.markdown, {
        path: props.screenshotPath,
        url: screenshotUrl,
      });
      // A blob download keeps the desktop app from opening an external browser.
      const blobUrl = URL.createObjectURL(
        new Blob([new Uint8Array(bytes)], { type: "application/zip" }),
      );
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = props.fileName;
      anchor.click();
      setStatus("idle");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <>
      {status === "failed" ? (
        <span className="text-xs text-destructive-foreground" role="alert">
          <T>Could not create the ZIP. Try again.</T>
        </span>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={url === null || status === "saving"}
        onClick={() => {
          if (url !== null) void download(url);
        }}
      >
        <DownloadIcon aria-hidden />
        <T>Download ZIP</T>
      </Button>
    </>
  );
}

/** A failed scenario's bug report: preview it, edit it, then copy or download it. */
export function ThreadDetailsBugReport(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly run: QaRun;
  readonly scenario: QaScenario;
}) {
  const gt = useGT();
  const allowed = useAtomValue(
    serverEnvironment.buildQaBugReport.permissionAtom(props.environmentId),
  );
  const build = useAtomCommand(serverEnvironment.buildQaBugReport, {
    label: "build QA bug report",
    reportFailure: false,
  });
  // Null while the dialog is closed; edits live only as long as it is open.
  const [preview, setPreview] = useState<Preview | null>(null);
  const [showScreenshot, setShowScreenshot] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => setCopyFailed(true),
  });
  // A response for a closed or retried preview is dropped.
  const latestRequest = useRef(0);

  const load = async () => {
    const request = ++latestRequest.current;
    setPreview({ status: "loading" });
    setShowScreenshot(false);
    setCopyFailed(false);
    const result = await build({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        runId: props.run.runId,
        scenarioIndex: props.scenario.index,
      },
    });
    if (request !== latestRequest.current) return;
    if (result._tag === "Success") {
      setPreview({ status: "ready", report: result.value, text: result.value.markdown });
      return;
    }
    const failure = isAtomCommandInterrupted(result) ? null : squashAtomCommandFailure(result);
    setPreview({
      status: "error",
      message: failure instanceof Error ? failure.message : gt("Could not create the bug report."),
    });
  };

  const close = () => {
    latestRequest.current += 1;
    setPreview(null);
  };

  if (!allowed) return null;
  const ready = preview?.status === "ready" ? preview : null;
  return (
    <>
      <Button type="button" size="sm" onClick={() => void load()}>
        <CopyIcon aria-hidden />
        <T>Copy bug report</T>
      </Button>
      <Dialog open={preview !== null} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              <T>Bug report preview</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Alert variant="warning">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription>
                  <T>
                    Check for private data before sharing. Steps may be incomplete: only successful
                    browser actions from the agent are recorded.
                  </T>
                </AlertDescription>
              </Alert>
              {ready && ready.report.omittedStepCount > 0 ? (
                <p className="m-0 text-xs text-warning-foreground">
                  <T>
                    Steps left out to keep the report short:{" "}
                    <Var>{ready.report.omittedStepCount}</Var>. Check that no needed setup is
                    missing.
                  </T>
                </p>
              ) : null}
              {ready && !ready.report.stepLogAvailable ? (
                <p className="m-0 text-xs text-warning-foreground">
                  <T>This report has no recorded browser steps.</T>
                </p>
              ) : null}
              {preview?.status === "loading" ? (
                <p className="m-0 text-sm text-muted-foreground" role="status">
                  <T>Creating report…</T>
                </p>
              ) : null}
              {preview?.status === "error" ? (
                <Alert variant="error">
                  <AlertDescription>{preview.message}</AlertDescription>
                </Alert>
              ) : null}
              {ready ? (
                <Textarea
                  aria-label={gt("Bug report Markdown")}
                  size="sm"
                  rows={16}
                  spellCheck={false}
                  value={ready.text}
                  onChange={(event) => {
                    setCopyFailed(false);
                    setPreview({ ...ready, text: event.currentTarget.value });
                  }}
                />
              ) : null}
              {copyFailed ? (
                <Alert variant="error">
                  <AlertDescription>
                    <T>Could not copy. Select the text and copy it yourself.</T>
                  </AlertDescription>
                </Alert>
              ) : null}
              {showScreenshot && props.scenario.screenshotPath ? (
                <Screenshot
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  path={props.scenario.screenshotPath}
                  alt={props.scenario.scenario}
                />
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {props.scenario.screenshotPath ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={showScreenshot}
                onClick={() => setShowScreenshot(!showScreenshot)}
              >
                <ImageIcon aria-hidden />
                {showScreenshot ? <T>Hide screenshot</T> : <T>Show screenshot</T>}
              </Button>
            ) : null}
            {ready && props.scenario.screenshotPath ? (
              <DownloadZipButton
                environmentId={props.environmentId}
                threadId={props.threadId}
                markdown={ready.text}
                screenshotPath={props.scenario.screenshotPath}
                fileName={`bug-report-${props.run.runId}-${props.scenario.index + 1}.zip`}
              />
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={close}>
              <T>Cancel</T>
            </Button>
            {preview?.status === "error" ? (
              <Button type="button" size="sm" onClick={() => void load()}>
                <T>Try again</T>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={ready === null}
                onClick={() => {
                  if (!ready) return;
                  setCopyFailed(false);
                  copyToClipboard(ready.text);
                }}
              >
                {isCopied ? <T>Copied</T> : <T>Copy</T>}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
