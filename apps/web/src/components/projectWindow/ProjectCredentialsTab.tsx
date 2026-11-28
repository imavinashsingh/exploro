import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, QaCredential } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { KeyRoundIcon, Trash2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportQaFailure } from "../chat/ThreadDetailsRegression";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** One credential: the sites replays may type it on, and the ways to add a site or remove it. */
function CredentialRow(props: {
  readonly environmentId: EnvironmentId;
  readonly credential: QaCredential;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { credential } = props;
  const canForget = useAtomValue(
    serverEnvironment.forgetQaCredential.permissionAtom(props.environmentId),
  );
  const canAddSite = useAtomValue(
    serverEnvironment.addQaCredentialSite.permissionAtom(props.environmentId),
  );
  const addSite = useAtomCommand(serverEnvironment.addQaCredentialSite, {
    label: "allow a site for a test credential",
    reportFailure: false,
  });
  const [site, setSite] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = await addSite({
      environmentId: props.environmentId,
      input: { credentialId: credential.credentialId, url: site.trim() },
    });
    if (result._tag === "Success") setSite("");
    else if (!isAtomCommandInterrupted(result))
      reportQaFailure(gt("Could not add the site"), squashAtomCommandFailure(result));
  };

  return (
    <li className="flex min-w-0 flex-col gap-2 border-b border-border/65 py-2 last:border-b-0">
      <div className="flex min-w-0 items-center gap-2">
        <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm">{credential.label}</span>
          {credential.sites.map((origin) => (
            <span key={origin} className="truncate text-xs text-muted-foreground">
              {origin}
            </span>
          ))}
        </span>
        {canForget ? (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Remove test credential {label}", { label: credential.label })}
            onClick={props.onRemove}
          >
            <Trash2Icon aria-hidden />
          </Button>
        ) : null}
      </div>
      {canAddSite ? (
        <form className="flex min-w-0 gap-2" onSubmit={(event) => void submit(event)}>
          <div className="min-w-0 flex-1">
            <Input
              type="url"
              aria-label={gt("Another site for {label}", { label: credential.label })}
              placeholder="https://staging.example.com"
              value={site}
              onChange={(event) => setSite(event.currentTarget.value)}
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={site.trim().length === 0}>
            <T>Allow site</T>
          </Button>
        </form>
      ) : null}
    </li>
  );
}

/** The sign-in values the project's suites type. Values stay on the server and are never shown. */
export function ProjectCredentialsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly credentials: ReadonlyArray<QaCredential>;
}) {
  const gt = useGT();
  const forgetCredential = useAtomCommand(serverEnvironment.forgetQaCredential, {
    label: "remove test credential",
    reportFailure: false,
  });
  const [confirmForget, setConfirmForget] = useState<QaCredential | null>(null);

  if (props.credentials.length === 0)
    return (
      <p className="m-0 px-3 py-6 text-center text-xs text-muted-foreground">
        <T>
          No test credentials. When a test asks for a sign-in value, choose to remember it for
          regression suites.
        </T>
      </p>
    );

  const forget = async (credential: QaCredential) => {
    setConfirmForget(null);
    const result = await forgetCredential({
      environmentId: props.environmentId,
      input: { credentialId: credential.credentialId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      reportQaFailure(gt("Could not remove the test credential"), squashAtomCommandFailure(result));
  };

  return (
    <div className="p-3">
      <ul className="m-0 flex list-none flex-col p-0">
        {props.credentials.map((credential) => (
          <CredentialRow
            key={credential.credentialId}
            environmentId={props.environmentId}
            credential={credential}
            onRemove={() => setConfirmForget(credential)}
          />
        ))}
      </ul>
      <AlertDialog
        open={confirmForget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmForget(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove this test credential?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Regression suites that type it stop at that step until you save it again.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => confirmForget && void forget(confirmForget)}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
