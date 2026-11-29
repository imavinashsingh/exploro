import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  QaRun,
  QaScenario,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { BotIcon, CameraIcon, PlayIcon, RepeatIcon, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { useRightPanelStore } from "../../rightPanelStore";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatVideoOffset } from "../chat/threadDetailsTestRun.logic";
import { Button } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

function EvidenceImage(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly path: string;
  readonly alt: string;
}) {
  const gt = useGT();
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "media-file",
    threadId: props.threadRef.threadId,
    path: props.path,
  });
  const url = asset._tag === "Success" ? asset.url : null;
  return (
    <button
      type="button"
      className="block w-full overflow-hidden rounded-md border border-border/65"
      onClick={() => useRightPanelStore.getState().openFile(props.threadRef, props.path)}
      aria-label={gt("Open screenshot: {name}", { name: props.alt })}
    >
      {url ? (
        <img
          src={url}
          alt={props.alt}
          className="block max-h-48 w-full bg-muted/40 object-contain"
          loading="lazy"
        />
      ) : (
        <span className="block h-20 bg-muted/40" />
      )}
    </button>
  );
}

function EvidenceVideo(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly path: string;
  readonly offsetMs: number;
}) {
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "media-file",
    threadId: props.threadId,
    path: props.path,
  });
  const url = asset._tag === "Success" ? asset.url : null;
  if (!url) return null;
  return (
    <video
      controls
      autoPlay
      preload="metadata"
      className="w-full rounded-md border border-border/65"
      src={`${url}#t=${Math.floor(props.offsetMs / 1000)}`}
    />
  );
}

const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

/** The replay's capture beside the suite's baseline, with the way to accept a new look. */
function VisualEvidence(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly run: QaRun;
  readonly scenario: QaScenario;
  readonly visual: NonNullable<QaScenario["visual"]>;
}) {
  const gt = useGT();
  const { visual } = props;
  const canAccept = useAtomValue(
    serverEnvironment.acceptQaBaseline.permissionAtom(props.environmentId),
  );
  const accept = useAtomCommand(serverEnvironment.acceptQaBaseline, {
    label: "accept regression baseline",
  });
  const [accepted, setAccepted] = useState(false);
  const differs = visual.diffRatio !== null && visual.diffRatio > visual.threshold;
  const images = [
    [gt("Baseline"), visual.baselinePath],
    [gt("Replay", { $context: "noun, a regression replay capture" }), visual.capturePath],
    [gt("Difference"), visual.diffPath],
  ].filter((image): image is [string, string] => image[1] !== null);
  const acceptBaseline = async () => {
    if (props.run.suiteId === null) return;
    const result = await accept({
      environmentId: props.environmentId,
      input: {
        suiteId: props.run.suiteId,
        threadId: props.threadRef.threadId,
        runId: props.run.runId,
        scenarioIndex: props.scenario.index,
      },
    });
    if (result._tag === "Success") setAccepted(true);
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground">
        {visual.diffRatio === null
          ? gt("Visual: no baseline yet; this capture is now the baseline.")
          : gt("Visual: {diff} of pixels differ (allowed {threshold}).", {
              diff: percent(visual.diffRatio),
              threshold: percent(visual.threshold),
            })}
      </span>
      {visual.diffRatio === null ? null : (
        <div className="grid grid-cols-3 gap-1">
          {images.map(([label, path]) => (
            <div key={label} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-2xs text-muted-foreground">{label}</span>
              <EvidenceImage
                environmentId={props.environmentId}
                threadRef={props.threadRef}
                path={path}
                alt={`${label}: ${props.scenario.scenario}`}
              />
            </div>
          ))}
        </div>
      )}
      {differs && canAccept && props.run.suiteId !== null ? (
        <Button
          size="xs"
          variant="outline"
          disabled={accepted}
          onClick={() => void acceptBaseline()}
        >
          {accepted ? gt("Accepted as new baseline") : gt("Accept as new baseline")}
        </Button>
      ) : null}
    </div>
  );
}

type DetailTab = "errors" | "steps";

function Source(props: { readonly icon: LucideIcon; readonly children: ReactNode }) {
  return (
    <div className="flex items-center gap-1 text-2xs font-medium text-muted-foreground">
      <props.icon aria-hidden className="size-3" />
      {props.children}
    </div>
  );
}

/** One scenario's proof, with what the agent reported kept apart from what Exploro captured. */
export function ScenarioEvidence(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly run: QaRun;
  readonly scenario: QaScenario;
}) {
  const gt = useGT();
  const { scenario } = props;
  const [tab, setTab] = useState<DetailTab>("errors");
  const [showVideo, setShowVideo] = useState(false);
  const replay = props.run.kind === "regression";
  const facts = [
    scenario.severity ? [gt("Severity"), scenario.severity] : null,
    scenario.expected
      ? [gt("Expected", { $context: "expected result of a test" }), scenario.expected]
      : null,
    scenario.actual
      ? [gt("Actual", { $context: "actual result of a test" }), scenario.actual]
      : null,
  ].filter((fact): fact is [string, string] => fact !== null);
  // Steps and requests can repeat, so their position is part of their identity.
  const steps = scenario.steps.map((step, position) => ({ id: `${position}:${step}`, step }));
  const requests = scenario.failedRequests.map((request, position) => ({
    id: `${position}:${request.method} ${request.url}`,
    request,
  }));
  const openFile = (path: string) => useRightPanelStore.getState().openFile(props.threadRef, path);
  return (
    <div className="flex flex-col gap-3 text-xs">
      {scenario.downgradeReason ? (
        <p className="m-0 text-warning-foreground">{scenario.downgradeReason}</p>
      ) : null}
      <section className="flex flex-col gap-1">
        <Source icon={replay ? RepeatIcon : BotIcon}>
          {replay ? <T>Replay result</T> : <T>Agent's report</T>}
        </Source>
        <p className="m-0 whitespace-pre-wrap text-foreground/85">{scenario.note}</p>
        {facts.length > 0 ? (
          <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-2 gap-y-0.5">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="m-0 min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>
      <section className="flex flex-col gap-1.5">
        <Source icon={CameraIcon}>
          <T>Captured by Exploro</T>
        </Source>
        {scenario.pageUrl ? <span className="break-all">{scenario.pageUrl}</span> : null}
        {scenario.screenshotPath ? (
          <EvidenceImage
            environmentId={props.environmentId}
            threadRef={props.threadRef}
            path={scenario.screenshotPath}
            alt={scenario.scenario}
          />
        ) : (
          <p className="m-0 text-muted-foreground">
            <T>No screenshot</T>
          </p>
        )}
        {scenario.visual ? (
          <VisualEvidence
            environmentId={props.environmentId}
            threadRef={props.threadRef}
            run={props.run}
            scenario={scenario}
            visual={scenario.visual}
          />
        ) : null}
        {props.run.video && scenario.videoOffsetMs !== null ? (
          <div className="flex flex-col items-start gap-1">
            <Button
              size="xs"
              variant="outline"
              aria-expanded={showVideo}
              onClick={() => setShowVideo(!showVideo)}
            >
              <PlayIcon aria-hidden />
              {showVideo ? (
                <T>Hide video</T>
              ) : (
                <T>
                  Watch video from <Var>{formatVideoOffset(scenario.videoOffsetMs)}</Var>
                </T>
              )}
            </Button>
            {/* Mounted only on request, so opening a result loads no video. */}
            {showVideo ? (
              <EvidenceVideo
                environmentId={props.environmentId}
                threadId={props.threadRef.threadId}
                path={props.run.video.path}
                offsetMs={scenario.videoOffsetMs}
              />
            ) : null}
          </div>
        ) : null}
      </section>
      <ToggleGroup
        aria-label={gt("Evidence details")}
        value={[tab]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "errors" || value === "steps") setTab(value);
        }}
      >
        <ToggleGroupItem value="errors">
          <T>
            Errors <Var>{scenario.consoleErrorCount + scenario.failedRequestCount}</Var>
          </T>
        </ToggleGroupItem>
        <ToggleGroupItem value="steps">
          <T>Steps</T>
        </ToggleGroupItem>
      </ToggleGroup>
      {tab === "errors" ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-2xs text-muted-foreground">
            <T>Seen since the previous verdict. They may not be the cause.</T>
          </p>
          <div className="text-muted-foreground">
            <T>
              Failed requests: <Var>{scenario.failedRequestCount}</Var>
            </T>
          </div>
          {requests.length > 0 ? (
            <ul className="m-0 list-none p-0 font-mono text-2xs">
              {requests.map(({ id, request }) => (
                <li key={id} className="break-all">
                  {request.status ?? "ERR"} {request.method} {request.url}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="text-muted-foreground">
            <T>
              Console errors: <Var>{scenario.consoleErrorCount}</Var>
            </T>
          </div>
          {scenario.consoleErrors.length > 0 ? (
            <pre className="m-0 max-h-48 overflow-auto rounded-md bg-muted/40 p-1.5 font-mono text-2xs whitespace-pre-wrap break-words">
              {scenario.consoleErrors.join("\n")}
            </pre>
          ) : null}
          <div className="flex flex-wrap gap-1">
            {scenario.consolePath ? (
              <Button size="xs" variant="outline" onClick={() => openFile(scenario.consolePath!)}>
                <T>Console log</T>
              </Button>
            ) : null}
            {scenario.networkPath ? (
              <Button size="xs" variant="outline" onClick={() => openFile(scenario.networkPath!)}>
                <T>Network log</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">
            {scenario.stepsSource === "agent" ? (
              <T>Reported by the agent</T>
            ) : scenario.stepsSource === "browser" ? (
              <T>Browser actions (names only)</T>
            ) : scenario.stepsSource === "replay" ? (
              <T>Regression script. It may include steps that did not run.</T>
            ) : (
              <T>Source not recorded</T>
            )}
          </span>
          {steps.length > 0 ? (
            <ol className="m-0 list-decimal ps-4">
              {steps.map(({ id, step }) => (
                <li key={id}>{step}</li>
              ))}
            </ol>
          ) : (
            <p className="m-0 text-muted-foreground">
              <T>No steps were saved.</T>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
