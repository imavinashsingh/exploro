// Effect's FileSystem cannot make a junction.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewDiagnostics from "../preview/PreviewDiagnostics.ts";
import { QA_MAX_SCREENSHOT_BYTES } from "./qaEvidence.ts";
import * as QaFolders from "./QaFolders.ts";
import * as QaRuns from "./QaRuns.ts";

const threadId = ThreadId.make("thread-qa-1");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const page = (overrides: Partial<QaRuns.QaPageCapture> = {}): QaRuns.QaPageCapture => ({
  url: "https://shop.test/login",
  title: "Login",
  png: PNG,
  consoleEntries: [{ level: "error", text: "Uncaught TypeError: x is undefined", timestamp: "t" }],
  networkEntries: [
    {
      url: "https://shop.test/api/login?session=abc",
      method: "POST",
      status: 500,
      failed: false,
      timestamp: "t",
    },
  ],
  actionTimeline: [],
  ...overrides,
});

/** Every thread belongs to a project at `root`; with no root, to none. */
const foldersAt = (root: string | null, threadTitle = "Login check") => {
  const project = root === null ? null : { projectId: ProjectId.make("shop"), root };
  return Layer.succeed(
    QaFolders.QaFolders,
    QaFolders.QaFolders.of({
      forThread: () => Effect.succeed(project === null ? null : { ...project, threadTitle }),
      forProject: () => Effect.succeed(project),
      projects: Effect.succeed(project === null ? [] : [project]),
    }),
  );
};

const userSaid = (text: string) =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadRecords: () => Effect.succeed({ messages: [{ text }] } as never),
  });

let randomSeed = 0;
type QaRunsTestServices =
  | QaRuns.QaRuns
  | PreviewDiagnostics.PreviewDiagnostics
  | FileSystem.FileSystem
  | Path.Path;

/** One server start over `baseDir`. */
const startServer = <A, E>(
  baseDir: string,
  projectRoot: string | null,
  body: Effect.Effect<A, E, QaRunsTestServices>,
  threadTitle?: string,
) =>
  body.pipe(
    Effect.provide(
      QaRuns.layer.pipe(
        Layer.provideMerge(PreviewDiagnostics.layer),
        Layer.provide(foldersAt(projectRoot, threadTitle)),
        Layer.provide(userSaid("Sign in as ada. The password is s3cret_pw!")),
        Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        Layer.provide(
          Layer.succeed(
            SecureRandom.SecureRandom,
            SecureRandom.make((size) => new Uint8Array(size).fill((randomSeed += 1))),
          ),
        ),
      ),
    ),
  );

const tempDir = (name: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeTempDirectoryScoped({ prefix: `exploro-qa-${name}-` }),
  );

const withQaRuns = <A, E>(body: Effect.Effect<A, E, QaRunsTestServices>) =>
  Effect.flatMap(tempDir("runs"), (baseDir) => startServer(baseDir, null, body));

const loginPasses = { scenario: "Login", verdict: "PASS", note: "ok" } as const;
const recordAndFinish = Effect.gen(function* () {
  const qaRuns = yield* QaRuns.QaRuns;
  yield* qaRuns.appendStep(threadId, { kind: "press", key: "Enter" });
  yield* qaRuns.recordEvidence(threadId, loginPasses, page());
  return (yield* qaRuns.finishRun(threadId, { projectId: ProjectId.make("shop") }))!;
});
const listRuns = Effect.flatMap(QaRuns.QaRuns, (qaRuns) => qaRuns.list(threadId));

it.layer(NodeServices.layer)("QaRuns", (it) => {
  it.effect("writes the manifest, evidence and self-contained reports", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const scenario = yield* qaRuns.recordEvidence(
          threadId,
          {
            scenario: "Wrong password is rejected",
            verdict: "FAIL",
            note: "Server error instead of a message",
            severity: "major",
            steps: ["Open /login", "Submit a wrong password"],
          },
          page(),
        );
        assert.strictEqual(scenario.verdict, "FAIL");
        assert.strictEqual(scenario.consoleErrorCount, 1);
        assert.strictEqual(scenario.failedRequestCount, 1);
        assert.strictEqual(
          scenario.failedRequests[0]?.url,
          "https://shop.test/api/login?session=REDACTED",
        );
        assert.deepStrictEqual(yield* fs.readFile(scenario.screenshotPath!), PNG);

        const finished = yield* qaRuns.finishRun(threadId, { projectId: ProjectId.make("shop") });
        assert.isNotNull(finished);
        const manifest = JSON.parse(yield* fs.readFileString(path.join(finished!.dir, "run.json")));
        assert.strictEqual(manifest.scenarios[0].scenario, "Wrong password is rejected");
        assert.strictEqual(manifest.projectId, "shop");
        assert.isNotNull(manifest.finishedAt);
        assert.strictEqual(
          path.basename(scenario.screenshotPath!),
          "01-wrong-password-is-rejected.png",
        );

        const html = yield* fs.readFileString(finished!.reportHtmlPath!);
        assert.include(html, "data:image/png;base64,");
        assert.include(html, "video unavailable");
        assert.notMatch(html, /(?:src|href)="(?:https?:)?\/\//);
        const markdown = yield* fs.readFileString(finished!.reportMarkdownPath!);
        assert.include(markdown, "FAIL 1");
        for (const report of [html, markdown]) {
          assert.include(report, "Recorded at");
          assert.include(report, "500 POST https://shop.test/api/login?session=REDACTED");
          assert.include(report, "Errors are those since the previous result.");
        }
      }),
    ),
  );

  it.effect("keeps chat passwords and secrets in addresses out of everything it saves", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        const leak = "s3cret_pw!";
        const scenario = yield* qaRuns.recordEvidence(
          threadId,
          {
            scenario: `Login with ${leak}`,
            verdict: "FAIL",
            note: `Typed ${leak} at https://shop.test/reset?token=tok123`,
            expected: `${leak} is accepted`,
            actual: `${leak} is rejected`,
            steps: [`Type ${leak}`],
          },
          page({
            url: `https://shop.test/login?pw=${encodeURIComponent(leak)}&token=tok123`,
            title: `Login ${leak}`,
            consoleEntries: [
              {
                level: "error",
                text: `bad password ${leak}`,
                source: `app.js?${leak}`,
                timestamp: "t",
              },
            ],
            networkEntries: [
              {
                url: `https://shop.test/api/users/${encodeURIComponent(leak)}`,
                method: "GET",
                status: 500,
                failed: true,
                errorText: `refused ${leak}`,
                timestamp: "t",
              },
            ],
          }),
          [
            { kind: "textVisible", text: `Welcome ${leak}` },
            { kind: "textVisible", text: "Welcome back" },
          ],
        );
        assert.deepStrictEqual(scenario.checks, [{ kind: "textVisible", text: "Welcome back" }]);
        const finished = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
        const saved = [
          `${finished.dir}/run.json`,
          finished.reportMarkdownPath!,
          finished.reportHtmlPath!,
          scenario.consolePath!,
          scenario.networkPath!,
        ];
        for (const file of saved) {
          const text = yield* fs.readFileString(file);
          assert.notInclude(text, "s3cret", file);
          assert.notInclude(text, "tok123", file);
        }
        assert.notInclude(scenario.screenshotPath!, "s3cret");
      }),
    ),
  );

  // The tab's own buffers keep 200 entries, successful requests included.
  it.effect("keeps errors the tab no longer holds, for the verdict after them only", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const diagnostics = yield* PreviewDiagnostics.PreviewDiagnostics;
        const fs = yield* FileSystem.FileSystem;
        const cleanPage = page({ consoleEntries: [], networkEntries: [] });
        const timestamp = "1970-01-01T00:00:00.000Z";
        const request = (index: number) =>
          diagnostics.report(threadId, {
            kind: "request",
            timestamp,
            method: "GET",
            url: `https://shop.test/api/item/${index}?token=tok123`,
            status: 500,
          });
        yield* qaRuns.ensureRun(threadId, { site: "https://shop.test/" });
        for (let index = 1; index <= 60; index += 1) request(index);
        diagnostics.report(threadId, { kind: "console", timestamp, text: "boom s3cret_pw!" });
        const first = yield* qaRuns.recordEvidence(threadId, loginPasses, cleanPage);
        assert.strictEqual(first.failedRequestCount, 60);
        assert.strictEqual(first.consoleErrorCount, 1);
        const saved = yield* fs.readFileString(first.errorsPath!);
        assert.notInclude(saved, "tok123");
        assert.notInclude(saved, "s3cret");
        const kept = JSON.parse(saved);
        assert.strictEqual(kept.requests.length, 50);
        assert.include(kept.requests[0].url, "/item/11?");
        assert.include(kept.requests.at(-1).url, "/item/60?");
        assert.strictEqual(kept.requestsLeftOut, 10);
        assert.include(first.failedRequests.at(-1)!.url, "/item/60?");

        request(61);
        const second = yield* qaRuns.recordEvidence(threadId, loginPasses, cleanPage);
        assert.strictEqual(second.failedRequestCount, 1);
        assert.strictEqual(second.consoleErrorCount, 0);
        const finished = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
        const html = yield* fs.readFileString(finished.reportHtmlPath!);
        assert.include(html, "/item/11?");
        assert.include(html, "10 earlier");
      }),
    ),
  );

  it.effect("keeps every browser action, failed ones too, apart from the replay's steps", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const timestamp = "1970-01-01T00:00:00.000Z";
        yield* qaRuns.appendAction(threadId, {
          timestamp,
          description: "Open https://shop.test/login?token=tok123",
          error: null,
          png: null,
        });
        yield* qaRuns.appendAction(threadId, {
          timestamp,
          description: "Type \"s3cret_pw!\" into getByLabel('Email')",
          error: "No element matches",
          png: PNG,
        });
        const scenario = yield* qaRuns.recordEvidence(threadId, loginPasses, {
          ...page(),
          capturedAt: "1970-01-01T00:00:05.000Z",
        });
        assert.strictEqual(scenario.actionCount, 2);
        assert.strictEqual(scenario.screenshotAt, "1970-01-01T00:00:05.000Z");
        const finished = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
        const actions = yield* qaRuns.readActions(finished);
        assert.deepStrictEqual(
          actions.map((action) => action.error),
          [null, "No element matches"],
        );
        const failedShot = path.join(finished.dir, "evidence", actions[1]!.screenshot!);
        assert.deepStrictEqual(yield* fs.readFile(failedShot), PNG);
        const markdown = yield* fs.readFileString(finished.reportMarkdownPath!);
        assert.include(markdown, "Starting page: https://shop.test/login?token=REDACTED");
        assert.include(markdown, "2. 1970-01-01T00:00:00.000Z FAILED: Type");
        assert.notInclude(markdown, "s3cret");
        assert.notInclude(markdown, "tok123");
        assert.deepStrictEqual(yield* qaRuns.readSteps(finished), []);
      }),
    ),
  );

  it.effect("saves a takeover's errors and times, also after the run finished", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const diagnostics = yield* PreviewDiagnostics.PreviewDiagnostics;
        const fs = yield* FileSystem.FileSystem;
        const cleanPage = page({ consoleEntries: [], networkEntries: [] });
        yield* qaRuns.recordEvidence(threadId, loginPasses, cleanPage);
        yield* qaRuns.finishRun(threadId, { projectId: null });

        const timestamp = "1970-01-01T00:00:00.000Z";
        const control = (controlled: boolean) =>
          diagnostics.report(threadId, { kind: "takeover", tabId: "tab-1", controlled, timestamp });
        const saved = yield* qaRuns.subscribe(threadId).pipe(
          Stream.filter(({ runs }) => runs[0]?.takeovers[0]?.endedAt != null),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        control(true);
        diagnostics.report(threadId, { kind: "console", timestamp, text: "broke by hand" });
        control(false);
        const run = Option.getOrThrow(yield* Fiber.join(saved)).runs[0]!;
        assert.isNotNull(run.finishedAt);
        const errors = yield* fs.readFileString(run.takeovers[0]!.errorsPath!);
        assert.include(errors, "broke by hand");
        const markdown = yield* fs.readFileString(run.reportMarkdownPath!);
        assert.include(markdown, "The tester took control of the browser");
        assert.include(markdown, "The tester released control");
        assert.include(markdown, "broke by hand");

        // Saving the takeover took nothing from the next result.
        const next = yield* qaRuns.recordEvidence(threadId, loginPasses, cleanPage);
        assert.deepStrictEqual(next.consoleErrors, ["broke by hand"]);
      }),
    ),
  );

  it.effect("bundles each current failure at finish, and explains a corrected one", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fails = (scenario: string) =>
          qaRuns.recordEvidence(
            threadId,
            { scenario, verdict: "FAIL", note: "Broke {here}", expected: "Works" },
            page(),
          );
        yield* qaRuns.appendAction(threadId, {
          timestamp: "1970-01-01T00:00:00.000Z",
          description: "Open https://shop.test/login?token=tok123",
          error: null,
          png: null,
        });
        const first = yield* fails("Login");
        yield* fails("Logout");
        const finished = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
        const [login, logout] = finished.scenarios;
        const github = yield* fs.readFileString(login!.issue!.githubPath);
        assert.include(github, "## Login");
        assert.include(github, "1. Open https://shop.test/login?token=REDACTED");
        assert.include(github, "- `screenshot.png`");
        assert.include(yield* fs.readFileString(login!.issue!.jiraPath), "Broke \\{here\\}");
        const zip = Buffer.from(yield* fs.readFile(login!.issue!.zipPath)).toString("latin1");
        for (const name of ["github.md", "jira.txt", "steps.md", "screenshot.png", "errors.json"])
          assert.include(zip, name);
        assert.notInclude(zip, "tok123");
        const issueDir = path.dirname(login!.issue!.githubPath);
        // A file Exploro did not create stays.
        yield* fs.writeFileString(path.join(issueDir, "mine.txt"), "keep");

        yield* qaRuns.ensureRun(threadId, { site: null });
        const corrected = yield* qaRuns.recordEvidence(
          threadId,
          { scenario: "Login works", verdict: "PASS", note: "ok", supersedes: first.index },
          page(),
        );
        const again = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
        assert.strictEqual(again.scenarios[0]!.supersededBy, corrected.index);
        assert.include(
          yield* fs.readFileString(again.scenarios[0]!.issue!.githubPath),
          "Corrected by result 3",
        );
        assert.isFalse(yield* fs.exists(path.join(issueDir, "screenshot.png")));
        assert.isTrue(yield* fs.exists(path.join(issueDir, "mine.txt")));
        assert.deepStrictEqual(again.scenarios[1]!.issue, logout!.issue);
        assert.include(yield* fs.readFileString(again.reportMarkdownPath!), "PASS 1 · FAIL 1");

        const twice = yield* qaRuns
          .recordEvidence(
            threadId,
            { scenario: "x", verdict: "PASS", note: "y", supersedes: first.index },
            page(),
          )
          .pipe(Effect.flip);
        assert.include(twice.message, "already corrected");
      }),
    ),
  );

  it.effect("saves what runs learned in the project and gives it to the next thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* tempDir("runs");
      const project = yield* tempDir("project");
      const file = path.join(project, "qa-runs", "app-notes.md");
      const next = ThreadId.make("thread-qa-2");
      yield* startServer(
        baseDir,
        project,
        Effect.gen(function* () {
          const qaRuns = yield* QaRuns.QaRuns;
          assert.isNull(yield* qaRuns.notesFor(threadId, "https://shop.test/login"));
          yield* qaRuns.recordEvidence(threadId, loginPasses, page());
          const unsaved = (yield* qaRuns.finishRun(threadId, { projectId: null }))!;
          assert.include(
            yield* fs.readFileString(unsaved.reportMarkdownPath!),
            "did not submit what it learned",
          );

          const result = yield* qaRuns.learn(threadId, [
            { op: "add", section: "routes", text: "Login is behind the account menu" },
            { op: "add", section: "quirks", text: "The password is s3cret_pw!" },
          ]);
          assert.strictEqual(result.changes.length, 1);
          assert.strictEqual(result.refused.length, 1);
          const [run] = yield* qaRuns.list(threadId);
          const report = yield* fs.readFileString(run!.reportMarkdownPath!);
          assert.include(report, "Added");
          assert.include(report, "Login is behind the account menu");
          assert.notInclude(report + (yield* fs.readFileString(file)), "s3cret");

          const delivered = yield* qaRuns.notesFor(next, "https://shop.test/");
          assert.include(delivered, "https://shop.test (the site now open)");
          assert.include(delivered, "Login is behind the account menu");

          // An edit Exploro did not make is reported, and its secrets are not delivered.
          yield* fs.writeFileString(file, `${yield* fs.readFileString(file)}- Use s3cret_pw!\n`);
          yield* qaRuns.recordEvidence(next, loginPasses, page());
          assert.notInclude(yield* qaRuns.notesFor(next, null), "s3cret");
          yield* qaRuns.learn(next, []);
          const [second] = yield* qaRuns.list(next);
          assert.deepStrictEqual(second!.notes?.changedOutside, ["before"]);
        }),
      );
    }),
  );

  it.effect("cleans a value typed through the secure card from what it saves", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        yield* qaRuns.rememberSecret(threadId, "card-value-99");
        const scenario = yield* qaRuns.recordEvidence(
          threadId,
          { ...loginPasses, note: "Typed card-value-99" },
          page({ title: "card-value-99" }),
        );
        assert.strictEqual(scenario.note, "Typed [hidden]");
        assert.strictEqual(scenario.pageTitle, "[hidden]");
        assert.include(yield* qaRuns.secretsFor(threadId), "card-value-99");
      }),
    ),
  );

  it.effect("downgrades a verdict without a usable screenshot", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const missing = yield* qaRuns.recordEvidence(
          threadId,
          { scenario: "Login works", verdict: "PASS", note: "Dashboard shown" },
          page({ png: null }),
        );
        const oversized = yield* qaRuns.recordEvidence(
          threadId,
          { scenario: "Logout works", verdict: "FAIL", note: "Still signed in" },
          page({ png: new Uint8Array(QA_MAX_SCREENSHOT_BYTES + 1) }),
        );
        for (const scenario of [missing, oversized]) {
          assert.strictEqual(scenario.verdict, "INCONCLUSIVE");
          assert.isNull(scenario.screenshotPath);
        }
        assert.strictEqual(missing.requestedVerdict, "PASS");
        assert.strictEqual(oversized.requestedVerdict, "FAIL");
      }),
    ),
  );

  it.effect("continues the thread's run after a turn ends, and deletes a run with its folder", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        const input = { scenario: "Home loads", verdict: "PASS", note: "ok" } as const;
        yield* qaRuns.recordEvidence(threadId, input, page());
        const first = yield* qaRuns.finishRun(threadId, { projectId: null });
        yield* qaRuns.recordEvidence(threadId, { ...input, scenario: "Login" }, page());
        const runs = yield* qaRuns.list(threadId);
        assert.strictEqual(runs.length, 1);
        assert.strictEqual(runs[0]!.runId, first!.runId);
        assert.isNull(runs[0]!.finishedAt);
        assert.deepStrictEqual(
          runs[0]!.scenarios.map((scenario) => scenario.scenario),
          ["Home loads", "Login"],
        );

        yield* qaRuns.deleteRun({ threadId, runId: first!.runId });
        assert.isFalse(yield* fs.exists(first!.dir));
        assert.deepStrictEqual(yield* qaRuns.list(threadId), []);
      }),
    ),
  );

  it.effect("places each verdict after the steps taken so far, and keeps them on disk", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const navigate = { kind: "navigate", url: "https://shop.test/login" } as const;
        const press = { kind: "press", key: "Enter" } as const;
        const check = { kind: "textVisible", text: "Welcome" } as const;
        yield* qaRuns.appendStep(threadId, navigate);
        const first = yield* qaRuns.recordEvidence(
          threadId,
          { scenario: "Login page", verdict: "PASS", note: "ok" },
          page(),
          [check],
        );
        yield* qaRuns.appendStep(threadId, press);
        const second = yield* qaRuns.recordEvidence(
          threadId,
          { scenario: "Login", verdict: "PASS", note: "ok" },
          page(),
        );
        assert.deepStrictEqual([first.stepCount, second.stepCount], [1, 2]);
        assert.deepStrictEqual(first.checks, [check]);
        const finished = yield* qaRuns.finishRun(threadId, { projectId: null });
        assert.deepStrictEqual(yield* qaRuns.readSteps(finished!), [navigate, press]);
      }),
    ),
  );

  it.effect("keeps an agent's evidence and turn end out of a running replay", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const input = { scenario: "Home loads", verdict: "PASS", note: "ok" } as const;
        const replay = yield* qaRuns.startRegressionRun(threadId, {
          suiteId: "suite-1",
          site: "https://shop.test",
          dataRow: null,
        });
        const refused = yield* qaRuns.recordEvidence(threadId, input, page()).pipe(Effect.flip);
        assert.include(refused.message, "regression replay is running");
        yield* qaRuns.appendStep(threadId, { kind: "press", key: "Enter" });
        assert.isNull(yield* qaRuns.finishRun(threadId, { projectId: null }));
        const replayed = yield* qaRuns.recordReplayedScenario(threadId, input, page(), {
          checks: [],
          stepCount: 0,
        });
        assert.strictEqual(replayed.stepCount, 0);
        const finished = yield* qaRuns.finishRun(threadId, { projectId: null, kind: "regression" });
        assert.strictEqual(finished?.runId, replay.runId);
        assert.strictEqual(finished?.kind, "regression");
        assert.deepStrictEqual(yield* qaRuns.readSteps(finished!), []);
      }),
    ),
  );
  it.effect("keeps a project's run in its folder and trusts that folder over run.json", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* tempDir("data");
      const repository = yield* tempDir("project");
      const project = path.join(repository, "app");
      const outside = yield* tempDir("outside");
      yield* fs.makeDirectory(project);
      yield* fs.makeDirectory(path.join(repository, ".git"));
      const keep = path.join(outside, "keep.png");
      yield* fs.writeFile(keep, PNG);

      const run = yield* startServer(baseDir, project, recordAndFinish);
      assert.strictEqual(path.dirname(run.dir), path.join(project, "qa-runs"));
      assert.match(path.basename(run.dir), /^\d{4}-\d\d-\d\d_\d{4}_login-check$/);
      for (const file of ["run.json", "steps.jsonl", "report.html", "report.md"])
        assert.isTrue(yield* fs.exists(path.join(run.dir, file)), file);
      assert.strictEqual(
        yield* fs.readFileString(path.join(project, "qa-runs", ".gitignore")),
        "*\n",
      );

      // The agent can edit run.json: its paths must not reach outside the run's folder.
      const manifestPath = path.join(run.dir, "run.json");
      const manifest = JSON.parse(yield* fs.readFileString(manifestPath));
      manifest.dir = outside;
      manifest.scenarios[0].screenshotPath = keep;
      yield* fs.writeFileString(manifestPath, JSON.stringify(manifest));
      yield* startServer(
        baseDir,
        project,
        Effect.gen(function* () {
          const [loaded] = yield* listRuns;
          assert.strictEqual(loaded!.dir, run.dir);
          assert.strictEqual(
            loaded!.scenarios[0]!.screenshotPath,
            path.join(run.dir, "evidence", "keep.png"),
          );
          yield* (yield* QaRuns.QaRuns).deleteRun({ threadId, runId: run.runId });
        }),
      );
      assert.isFalse(yield* fs.exists(run.dir));
      assert.isTrue(yield* fs.exists(keep));
    }),
  );

  // A thread is often titled after its first message, sometimes cut short.
  it.effect("keeps a password in the thread's title out of run folder names", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      for (const title of ["Sign in with s3cret_pw!", "Sign in, password is s3cr..."]) {
        const baseDir = yield* tempDir("runs");
        const project = yield* tempDir("project");
        const old = yield* startServer(baseDir, null, recordAndFinish);
        const [moved] = yield* startServer(baseDir, project, listRuns, title);
        const fresh = yield* startServer(
          baseDir,
          yield* tempDir("project"),
          Effect.flatMap(QaRuns.QaRuns, (qaRuns) =>
            qaRuns.startRegressionRun(ThreadId.make("thread-qa-2"), {
              suiteId: "suite-1",
              site: null,
              dataRow: null,
            }),
          ),
          title,
        );
        assert.notStrictEqual(moved!.dir, old.dir);
        for (const run of [moved!, fresh]) {
          assert.include(path.basename(run.dir), "sign-in");
          assert.notInclude(path.basename(run.dir), "s3cr");
        }
      }
    }),
  );

  it.effect("saves outside a project whose qa-runs folder is a link leading out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* tempDir("data");
      const project = yield* tempDir("project");
      const outside = yield* tempDir("outside");
      // A junction needs no elevation on Windows; elsewhere the type is ignored.
      NodeFS.symlinkSync(outside, path.join(project, "qa-runs"), "junction");

      const run = yield* startServer(baseDir, project, recordAndFinish);
      assert.isTrue(run.dir.startsWith(baseDir));
      assert.deepStrictEqual(yield* fs.readDirectory(outside), []);
    }),
  );

  it.effect("moves an earlier run into its project once, and keeps it when it cannot", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* tempDir("data");
      const project = yield* tempDir("project");
      const old = yield* startServer(baseDir, null, recordAndFinish);

      const [stayed] = yield* startServer(baseDir, path.join(project, "missing"), listRuns);
      assert.strictEqual(stayed!.dir, old.dir);
      assert.isTrue(yield* fs.exists(path.join(old.dir, "evidence")));

      for (let start = 0; start < 2; start++) {
        const runs = yield* startServer(baseDir, project, listRuns);
        assert.strictEqual(runs.length, 1);
        assert.strictEqual(path.dirname(runs[0]!.dir), path.join(project, "qa-runs"));
        assert.deepStrictEqual(yield* fs.readFile(runs[0]!.scenarios[0]!.screenshotPath!), PNG);
        assert.isFalse(yield* fs.exists(old.dir));
      }
    }),
  );
});

it.layer(NodeServices.layer)("QaRuns reruns", (it) => {
  it.effect("starts a new run for a retest and leaves the earlier one unchanged", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const first = yield* recordAndFinish;
        assert.isTrue(yield* qaRuns.hasResults(threadId));

        const retest = yield* qaRuns.startRun(threadId);
        assert.isTrue(retest.started);
        assert.notStrictEqual(retest.run.runId, first.runId);
        // An attempt with nothing in it yet is not replaced by another.
        const again = yield* qaRuns.startRun(threadId);
        assert.deepStrictEqual([again.started, again.run.runId], [false, retest.run.runId]);

        yield* qaRuns.recordEvidence(threadId, loginPasses, page());
        const runs = yield* qaRuns.list(threadId);
        assert.deepStrictEqual(
          runs.map((run) => [run.runId, run.scenarios.length]),
          [
            [retest.run.runId, 1],
            [first.runId, 1],
          ],
        );
        assert.lengthOf(yield* qaRuns.readSteps(runs[0]!), 0);
        assert.lengthOf(yield* qaRuns.readSteps(runs[1]!), 1);
      }),
    ),
  );

  it.effect("gives a result no video time once the run's video is already saved", () =>
    withQaRuns(
      Effect.gen(function* () {
        const qaRuns = yield* QaRuns.QaRuns;
        const fs = yield* FileSystem.FileSystem;
        yield* qaRuns.ensureRun(threadId, { site: null });
        yield* qaRuns.markRecordingStarted(threadId, "1969-12-31T23:59:50.000Z");
        const during = yield* qaRuns.recordEvidence(threadId, loginPasses, page());
        assert.strictEqual(during.videoOffsetMs, 10_000);

        const video = yield* fs.makeTempFile();
        yield* qaRuns.attachVideo(threadId, { sourcePath: video, sizeBytes: 1 });
        yield* qaRuns.finishRun(threadId, { projectId: null });
        const followUp = yield* qaRuns.recordEvidence(threadId, loginPasses, page());
        assert.isNull(followUp.videoOffsetMs);
      }),
    ),
  );
});
