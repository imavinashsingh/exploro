import {
  QaCredential,
  QaRunError,
  qaSiteOrigin,
  SecretReference,
  type ProjectId,
  type QaCredentialId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

/** What a replay needs to type one credential. */
export interface QaResolvedCredential {
  readonly value: string;
  readonly sites: ReadonlyArray<string>;
  readonly passwordOnly: boolean;
}

/** Test credentials the user chose to remember for a project's regression suites. */
export class QaCredentials extends Context.Service<
  QaCredentials,
  {
    /**
     * Keeps a value as a new credential, numbering a name already taken. It updates a saved one
     * only when `replaces` names it, in this project, for this site and kind of field.
     */
    readonly remember: (input: {
      readonly projectId: ProjectId;
      readonly label: string;
      /** The origin of the page the value was typed into. */
      readonly site: string;
      readonly passwordOnly: boolean;
      readonly value: string;
      /** Where a secret provider holds the value; only this is then kept. */
      readonly reference: SecretReference | undefined;
      /** The credential the user chose to update. */
      readonly replaces?: QaCredentialId | undefined;
    }) => Effect.Effect<QaCredentialId, QaRunError>;
    /** The credential, only for the project it was saved in. */
    readonly resolve: (
      projectId: ProjectId,
      credentialId: QaCredentialId,
    ) => Effect.Effect<Option.Option<QaResolvedCredential>, QaRunError>;
    readonly list: Effect.Effect<ReadonlyArray<QaCredential>, QaRunError>;
    /** Lets replays type the credential on one more site. Only the user can call this. */
    readonly addSite: (
      credentialId: QaCredentialId,
      url: string,
    ) => Effect.Effect<void, QaRunError>;
    readonly forget: (credentialId: QaCredentialId) => Effect.Effect<void, QaRunError>;
    readonly changes: Stream.Stream<void>;
  }
>()("t3/qa/QaCredentials") {}

const IndexJson = Schema.fromJsonString(Schema.Array(QaCredential));
const decodeIndex = Schema.decodeUnknownOption(IndexJson);
const encodeIndex = Schema.encodeEffect(IndexJson);
const StoredValue = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ value: Schema.String }),
    Schema.Struct({ reference: SecretReference }),
  ]),
);
const decodeStored = Schema.decodeUnknownOption(StoredValue);
const encodeStored = Schema.encodeEffect(StoredValue);
const failure = (message: string) => (cause: unknown) => new QaRunError({ message, cause });

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const store = yield* ServerSecretStore.ServerSecretStore;
  const resolver = yield* SecretResolver.SecretResolver;
  const changes = yield* PubSub.unbounded<void>();
  const lock = yield* Semaphore.make(1);
  // The index holds labels and sites only, outside every project; values stay in the secret store.
  const indexPath = path.join(config.stateDir, "qa-credentials.json");

  const load = fileSystem.readFileString(indexPath).pipe(
    Effect.map((text) => Option.getOrElse(decodeIndex(text), () => [])),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed([] as ReadonlyArray<QaCredential>),
    ),
    Effect.mapError(failure("Could not read the test credentials.")),
  );

  const write = (entries: ReadonlyArray<QaCredential>) =>
    encodeIndex(entries).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: indexPath, contents: `${contents}\n` }),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(failure("Could not save the test credentials.")),
    );

  const publish = PubSub.publish(changes, undefined);

  const remember: QaCredentials["Service"]["remember"] = Effect.fn("QaCredentials.remember")(
    function* (input) {
      const savedAt = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
      const credentialId = yield* lock.withPermit(
        Effect.gen(function* () {
          const entries = yield* load;
          // An update the saved credential's limits would not allow is kept as a new one.
          const existing = entries.find(
            (entry) =>
              entry.credentialId === input.replaces &&
              entry.projectId === input.projectId &&
              entry.sites.includes(input.site) &&
              entry.passwordOnly === input.passwordOnly,
          );
          const credentialId =
            existing?.credentialId ??
            (`qa-cred-${Hex.encode(yield* random.randomBytes(12))}` as QaCredentialId);
          const taken = new Set(
            entries
              .filter((entry) => entry.projectId === input.projectId)
              .map((entry) => entry.label.toLowerCase()),
          );
          const freeLabel = () => {
            let label = input.label;
            for (let number = 2; taken.has(label.toLowerCase()); number++)
              label = `${input.label} (${number})`;
            return label;
          };
          const label = existing?.label ?? freeLabel();
          const stored = yield* encodeStored(
            input.reference === undefined ? { value: input.value } : { reference: input.reference },
          );
          yield* store.set(credentialId, new TextEncoder().encode(stored));
          const entry: QaCredential = {
            credentialId,
            projectId: input.projectId,
            label,
            // Sites the user added stay with the credential when its value is replaced.
            sites: existing?.sites ?? [input.site],
            passwordOnly: input.passwordOnly,
            savedAt,
          };
          yield* write([entry, ...entries.filter((other) => other.credentialId !== credentialId)]);
          return credentialId;
        }).pipe(Effect.mapError(failure("Could not save the test credential."))),
      );
      yield* publish;
      return credentialId;
    },
  );

  const readReference = Effect.fnUntraced(function* (reference: SecretReference) {
    // The resolver keeps failed reads; a replay after unlocking the provider must read again.
    yield* resolver.invalidate([reference]);
    const [value] = yield* resolver.read([reference]);
    return value;
  });

  const resolve: QaCredentials["Service"]["resolve"] = Effect.fn("QaCredentials.resolve")(
    function* (projectId, credentialId) {
      const entry = (yield* load).find((candidate) => candidate.credentialId === credentialId);
      if (entry === undefined || entry.projectId !== projectId) return Option.none();
      const bytes = yield* store.get(credentialId);
      const stored = Option.flatMap(bytes, (content) =>
        decodeStored(new TextDecoder().decode(content)),
      );
      if (Option.isNone(stored)) return Option.none();
      const value =
        "value" in stored.value ? stored.value.value : yield* readReference(stored.value.reference);
      return value === undefined || value === ""
        ? Option.none()
        : Option.some({ value, sites: entry.sites, passwordOnly: entry.passwordOnly });
    },
    Effect.mapError(failure("Could not read the test credential.")),
  );

  const addSite: QaCredentials["Service"]["addSite"] = Effect.fn("QaCredentials.addSite")(
    function* (credentialId, url) {
      const origin = qaSiteOrigin(url);
      if (origin === null)
        return yield* new QaRunError({ message: "Enter an http or https address." });
      yield* lock.withPermit(
        Effect.gen(function* () {
          const entries = yield* load;
          if (!entries.some((entry) => entry.credentialId === credentialId))
            return yield* new QaRunError({ message: "That test credential no longer exists." });
          yield* write(
            entries.map((entry) =>
              entry.credentialId === credentialId && !entry.sites.includes(origin)
                ? { ...entry, sites: [...entry.sites, origin] }
                : entry,
            ),
          );
        }),
      );
      yield* publish;
    },
  );

  const forget: QaCredentials["Service"]["forget"] = Effect.fn("QaCredentials.forget")(
    function* (credentialId) {
      yield* lock.withPermit(
        Effect.gen(function* () {
          const entries = yield* load;
          // Only a listed id may name a secret to remove.
          if (!entries.some((entry) => entry.credentialId === credentialId)) return;
          // Value first: a failed index write leaves a label with nothing behind it, never the reverse.
          yield* store
            .remove(credentialId)
            .pipe(Effect.mapError(failure("Could not remove the test credential.")));
          yield* write(entries.filter((entry) => entry.credentialId !== credentialId));
        }),
      );
      yield* publish;
    },
  );

  return QaCredentials.of({
    remember,
    resolve,
    list: load,
    addSite,
    forget,
    changes: Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(QaCredentials, make);
