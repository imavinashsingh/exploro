import { pipe } from "effect/Function";
import {
  SECRET_REQUEST_DEFAULT_PLACEHOLDER,
  secretRequestAnswerInput,
  secretRequestCanRemember,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestLink,
  secretRequestNamesake,
  secretRequestPrivacyNote,
  secretRequestReference,
  secretRequestSources,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  QaCredentialId,
  SecretProviderId,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, ExternalLinkIcon, LockIcon, MinusIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { isSecretsFeatureEnabled } from "../../env";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SecretSourceSelect } from "../settings/SecretSourceInput";
import { WorkLogRow } from "./WorkLog";

export function SecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const messages = useMessages();
  const display = secretRequestDisplay(item, props.visibility, messages);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LockIcon
        : display.outcome === "saved"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return <PendingSecretRequestForm environmentId={props.environmentId} item={item} />;
}

const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];

function useSecretRequestSources(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const messages = useMessages();
  return isSecretsFeatureEnabled
    ? secretRequestSources(config, config?.settings.secretProviders ?? {}, messages)
    : NO_SOURCES;
}

/** The credential's name, and the explicit choice to update a saved one with the same name. */
function RememberDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly replaces: QaCredentialId | undefined;
  readonly disabled: boolean;
  readonly onNameChange: (name: string) => void;
  readonly onReplacesChange: (credentialId: QaCredentialId | undefined) => void;
}) {
  const gt = useGT();
  const nameId = useId();
  const shell = useThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const query = useEnvironmentQuery(
    serverEnvironment.qaSuitesLive({ environmentId: props.environmentId, input: {} }),
  );
  const namesake = secretRequestNamesake(query.data?.credentials, shell?.projectId, props.name);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor={nameId} className="text-xs text-muted-foreground">
        <T>Credential name, such as the account it belongs to</T>
      </label>
      <Input
        id={nameId}
        aria-label={gt("Credential name")}
        maxLength={120}
        value={props.name}
        disabled={props.disabled}
        onChange={(event) => props.onNameChange(event.currentTarget.value)}
      />
      {namesake !== null ? (
        <>
          <p className="text-xs text-muted-foreground">
            <T>This name is already saved. Your value is saved separately unless you update it.</T>
          </p>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground has-disabled:cursor-not-allowed">
            <Checkbox
              checked={props.replaces === namesake.credentialId}
              disabled={props.disabled}
              onCheckedChange={(checked) =>
                props.onReplacesChange(checked === true ? namesake.credentialId : undefined)
              }
            />
            <T>Update the saved one. Suites that use it will type the new value.</T>
          </label>
        </>
      ) : null}
    </div>
  );
}

function PendingSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { item } = props;
  const messages = useMessages();
  const inputId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const sources = useSecretRequestSources(props.environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const [remember, setRemember] = useState(false);
  // Null until edited, so the name follows the card's label.
  const [rememberName, setRememberName] = useState<string | null>(null);
  const [replaces, setReplaces] = useState<QaCredentialId | undefined>(undefined);
  const name = rememberName ?? item.label;
  const rememberAs = { remember, rememberName: name, rememberReplaces: replaces };
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(null);
  const source = sources.find((candidate) => candidate.id === sourceId) ?? null;
  const [secret, setSecret] = useState("");
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);

  const send = async (reply: SecretRequestReply) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer({ environmentId: props.environmentId, input }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      setSecret("");
      setReference("");
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      pipe(
        squashAtomCommandFailure(result),
        (failure) => secretRequestFailureMessage(failure, messages),
        setError,
      );
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (source === null) {
      void send({ type: "save", secret, ...rememberAs });
    } else if (secretRequestReference(source, reference) === undefined) {
      setError(source.invalidReferenceMessage);
    } else {
      void send({ type: "reference", source, reference, ...rememberAs });
    }
  };
  const draft = source === null ? secret : reference;
  const link = secretRequestLink(item);
  const describedBy = error !== null ? `${privacyId} ${errorId}` : privacyId;

  return (
    <form
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
      onSubmit={onSubmit}
      autoComplete="off"
      // On click, not pointerdown: the mousedown that follows a pointerdown
      // moves focus back off the input. A click that ends a text selection
      // leaves it alone so the reason can still be copied.
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest("input, button, a")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        document.getElementById(inputId)?.focus();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={inputId} className="text-sm font-medium text-foreground">
          {item.label}
        </label>
        {item.reason.trim() ? (
          <p className="text-sm wrap-anywhere text-muted-foreground">{item.reason}</p>
        ) : null}
      </div>
      {link !== null ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Button
            variant="outline"
            size="sm"
            render={<a href={link.href} target="_blank" rel="noopener noreferrer" />}
          >
            <T>
              Open <Var>{link.host}</Var>
            </T>
            <ExternalLinkIcon aria-hidden />
          </Button>
          {/* A link found in the reason is already shown there. */}
          {item.url !== undefined ? (
            <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{item.url}</p>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        {sources.length > 0 ? (
          <SecretSourceSelect
            value={source?.id ?? null}
            sources={sources}
            label={item.label}
            disabled={submitting}
            onValueChange={(next) => {
              setSourceId(next);
              setError(null);
            }}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          {source === null ? (
            <Input
              id={inputId}
              // A CSS-masked text field still exposes its value to screen readers.
              type="password"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              placeholder={item.placeholder ?? messages(SECRET_REQUEST_DEFAULT_PLACEHOLDER)}
              value={secret}
              disabled={submitting}
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setSecret(event.currentTarget.value)}
            />
          ) : (
            <Input
              id={inputId}
              font="mono"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={source.referencePlaceholder}
              value={reference}
              disabled={submitting}
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => {
                setReference(event.currentTarget.value);
                setError(null);
              }}
            />
          )}
        </div>
        <Button type="submit" disabled={submitting || draft.trim().length === 0}>
          <T>Save securely</T>
        </Button>
      </div>
      {secretRequestCanRemember(config, item) ? (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground has-disabled:cursor-not-allowed">
          <Checkbox
            checked={remember}
            disabled={submitting}
            onCheckedChange={(checked) => setRemember(checked === true)}
          />
          <T>Remember for this project's regression suites</T>
        </label>
      ) : null}
      {remember ? (
        <RememberDetails
          environmentId={props.environmentId}
          threadId={item.threadId}
          name={name}
          replaces={replaces}
          disabled={submitting}
          onNameChange={(next) => {
            setRememberName(next);
            setReplaces(undefined);
          }}
          onReplacesChange={setReplaces}
        />
      ) : null}
      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          {secretRequestPrivacyNote(item, messages)}
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={submitting}
          onClick={() => void send({ type: "decline" })}
        >
          <T>Decline</T>
        </Button>
      </div>
    </form>
  );
}
