import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  normalizeChangedPaths,
  parsePreflightArgs,
  planLocalPreflight,
} from "./local-preflight.mjs";

const cli = fileURLToPath(new URL("./local-preflight.mjs", import.meta.url));
const sampleSuites = [
  "canvas/canvas-note.e2e.mjs",
  "canvas/workspace-persistence.e2e.mjs",
  "library/navigation.e2e.mjs",
  "settings/settings.e2e.mjs",
];

test("parsePreflightArgs parses defaults, flags, inline values, and rejects invalid inputs", () => {
  assert.deepEqual(parsePreflightArgs([]), {
    mode: "push",
    base: null,
    dryRun: false,
    committedOnly: false,
    help: false,
  });

  assert.deepEqual(
    parsePreflightArgs(["--mode", "merge", "--base", "origin/master", "--dry-run", "--committed-only"]),
    {
      mode: "merge",
      base: "origin/master",
      dryRun: true,
      committedOnly: true,
      help: false,
    },
  );

  assert.deepEqual(parsePreflightArgs(["--mode=push", "--base=main", "--help"]), {
    mode: "push",
    base: "main",
    dryRun: false,
    committedOnly: false,
    help: true,
  });

  for (const badArgs of [
    ["--mode"],
    ["--mode", "invalid"],
    ["--mode=full"],
    ["--base"],
    ["--base", "--dry-run"],
    ["--unknown"],
  ]) {
    assert.throws(() => parsePreflightArgs(badArgs), JSON.stringify(badArgs));
  }
});

test("normalizeChangedPaths converts Windows separators, strips leading ./, and deduplicates", () => {
  assert.deepEqual(
    normalizeChangedPaths([
      ".\\apps\\web\\src\\a.ts",
      "apps/web/src/a.ts",
      "docs\\TESTING.md",
      "",
      "  ",
    ]),
    ["apps/web/src/a.ts", "docs/TESTING.md"],
  );
});

test("empty diff and docs-only changes plan zero steps with explanatory notes", () => {
  const empty = planLocalPreflight([]);
  assert.deepEqual(empty.steps, []);
  assert.equal(Object.values(empty.lanes).every((v) => v === false), true);
  assert.ok(empty.notes.some((note) => /no executable lanes/i.test(note)));

  const docsOnly = planLocalPreflight(["docs/TESTING.md", ".agents/engineering.md", "CONTRIBUTING.md"]);
  assert.deepEqual(docsOnly.steps, []);
  assert.equal(Object.values(docsOnly.lanes).every((v) => v === false), true);
  assert.ok(docsOnly.notes.some((note) => /no executable lanes/i.test(note)));
});

test("web-only changes in push mode run typecheck, lint, and unit tests without browser E2E", () => {
  const plan = planLocalPreflight(["apps/web/src/modules/canvas/core/CanvasEditor.tsx"], {
    mode: "push",
    allE2ESuites: sampleSuites,
  });

  assert.equal(plan.lanes.web, true);
  assert.equal(plan.lanes.browser, true);
  assert.equal(plan.lanes.server, false);
  assert.equal(plan.lanes.desktop, false);

  assert.deepEqual(
    plan.steps.map((step) => [step.id, step.cwd, step.cmd, step.args]),
    [
      ["web:typecheck", ".", "bun", ["run", "typecheck"]],
      ["web:lint", ".", "bun", ["run", "lint"]],
      ["web:test", ".", "bun", ["run", "test"]],
    ],
  );
  assert.equal(plan.steps.some((step) => step.id.startsWith("browser:")), false);
});

test("server-only changes adapt Go tests based on gcc availability", () => {
  const withoutGcc = planLocalPreflight(["apps/server/internal/httpapi/router.go"], {
    mode: "push",
    hasGcc: false,
  });
  assert.equal(withoutGcc.lanes.server, true);
  assert.equal(withoutGcc.lanes.web, false);
  assert.deepEqual(
    withoutGcc.steps.map((step) => [step.id, step.cwd, step.cmd, step.args]),
    [
      ["server:gofmt", ".", "node", ["scripts/verify/check-gofmt.mjs"]],
      ["server:vet", "apps/server", "go", ["vet", "./..."]],
      ["server:test", "apps/server", "go", ["test", "-count=1", "./..."]],
    ],
  );
  assert.ok(withoutGcc.notes.some((note) => /-race/.test(note) && /gcc/i.test(note)));

  const withGcc = planLocalPreflight(["apps/server/internal/httpapi/router.go"], {
    mode: "push",
    hasGcc: true,
  });
  assert.deepEqual(
    withGcc.steps.find((step) => step.id === "server:test"),
    {
      id: "server:test",
      label: "Go tests (-race)",
      cwd: "apps/server",
      cmd: "go",
      args: ["test", "-race", "./..."],
    },
  );
  assert.equal(withGcc.notes.some((note) => /gcc was not detected/i.test(note)), false);
});

test("release-policy-only changes resolve concrete *.test.mjs paths and gate Python/PyYAML steps", () => {
  const noPython = planLocalPreflight(["scripts/verify/local-preflight.mjs"], {
    mode: "push",
    hasPython: false,
    hasPyYaml: false,
  });
  assert.equal(noPython.lanes["release-policy"], true);
  assert.equal(noPython.lanes.desktop, false);
  const nodeStep = noPython.steps.find((step) => step.id === "release-policy:node-tests");
  assert.ok(nodeStep, "expected release-policy:node-tests step");
  assert.equal(nodeStep.cmd, "node");
  assert.equal(nodeStep.args[0], "--test");
  assert.ok(nodeStep.args.length > 2, "expected discovered .test.mjs files");
  assert.equal(nodeStep.args.some((arg) => arg.includes("*")), false, "globs must be expanded in JS");
  assert.ok(noPython.notes.some((note) => /test-desktop-workflow-yaml\.py/.test(note)));

  const pythonNoYaml = planLocalPreflight(["scripts/release/local-release-preflight.mjs"], {
    mode: "push",
    hasPython: true,
    hasPyYaml: false,
    policyTestFiles: ["scripts/verify/ci-plan.test.mjs"],
  });
  assert.deepEqual(
    pythonNoYaml.steps.map((step) => step.id),
    ["release-policy:node-tests", "release-policy:upgrade-inventory"],
  );
  assert.ok(pythonNoYaml.notes.some((note) => /test-desktop-workflow-yaml\.py/.test(note)));

  const pythonWithYaml = planLocalPreflight(["scripts/release/local-release-preflight.mjs"], {
    mode: "push",
    hasPython: true,
    hasPyYaml: true,
    pythonCmd: "python3",
    policyTestFiles: ["scripts/verify/ci-plan.test.mjs"],
  });
  assert.deepEqual(
    pythonWithYaml.steps.map((step) => [step.id, step.cmd, step.args]),
    [
      ["release-policy:node-tests", "node", ["--test", "scripts/verify/ci-plan.test.mjs"]],
      ["release-policy:upgrade-inventory", "python3", ["scripts/verify/test-desktop-upgrade-inventory.py"]],
      ["release-policy:workflow-yaml", "python3", ["scripts/verify/test-desktop-workflow-yaml.py"]],
    ],
  );
});

test("landing-only and mixed diffs combine only affected Tier 1 steps in push mode", () => {
  const landing = planLocalPreflight(["landing/src/pages/index.astro"], {
    mode: "push",
    landingTestFiles: ["landing/tests/hero.test.mjs"],
  });
  assert.deepEqual(
    landing.steps.map((step) => [step.id, step.cmd, step.args]),
    [
      ["landing:build", "bun", ["run", "--cwd", "landing", "build"]],
      ["landing:test", "node", ["--test", "landing/tests/hero.test.mjs"]],
    ],
  );

  const mixed = planLocalPreflight(
    [
      "apps/web/src/modules/canvas/core/CanvasEditor.tsx",
      "apps/server/internal/httpapi/router.go",
      "scripts/verify/ci-plan.mjs",
    ],
    {
      mode: "push",
      hasGcc: true,
      hasPython: false,
      policyTestFiles: ["scripts/verify/ci-plan.test.mjs"],
    },
  );
  assert.deepEqual(
    mixed.steps.map((step) => step.id),
    [
      "release-policy:node-tests",
      "web:typecheck",
      "web:lint",
      "web:test",
      "server:gofmt",
      "server:vet",
      "server:test",
    ],
  );
});

test("merge mode adds affected browser E2E, SQLite upgrade preservation notes, and Rust cargo test for desktop shell", () => {
  const canvasMerge = planLocalPreflight(["apps/web/src/modules/canvas/core/CanvasEditor.tsx"], {
    mode: "merge",
    allE2ESuites: sampleSuites,
    changedFilesPath: "/tmp/changed-files.json",
  });
  assert.deepEqual(
    canvasMerge.steps.map((step) => step.id),
    ["web:typecheck", "web:lint", "web:test", "browser:build-web", "browser:e2e"],
  );
  const e2eStep = canvasMerge.steps.find((step) => step.id === "browser:e2e");
  assert.deepEqual(e2eStep.args, [
    "scripts/verify/browser-e2e.mjs",
    "--mode",
    "affected",
    "--changed-files",
    "/tmp/changed-files.json",
  ]);
  assert.ok(canvasMerge.notes.some((note) => /2 affected suite\(s\)/.test(note)));

  const storageAndDesktopMerge = planLocalPreflight(
    [
      "apps/server/internal/infra/sqlite/open.go",
      "apps/desktop/src-tauri/src/lib.rs",
    ],
    {
      mode: "merge",
      hasGcc: false,
      hasPython: false,
      allE2ESuites: sampleSuites,
      policyTestFiles: ["scripts/verify/ci-plan.test.mjs"],
    },
  );
  assert.ok(storageAndDesktopMerge.notes.some((note) => /TestUpgradePreservation/.test(note)));
  assert.ok(storageAndDesktopMerge.notes.some((note) => /full affected browser regression \(4 suites\)/.test(note)));
  const cargoStep = storageAndDesktopMerge.steps.find((step) => step.id === "desktop:cargo-test");
  assert.deepEqual(cargoStep, {
    id: "desktop:cargo-test",
    label: "Desktop Rust shell tests",
    cwd: ".",
    cmd: "cargo",
    args: ["test", "--manifest-path", "apps/desktop/src-tauri/Cargo.toml", "--locked"],
  });
  assert.ok(storageAndDesktopMerge.notes.some((note) => /task desktop:check/.test(note)));

  const desktopWebPlatform = planLocalPreflight(["apps/web/src/platform/desktop/ipc.ts"], {
    mode: "merge",
    allE2ESuites: sampleSuites,
  });
  assert.ok(desktopWebPlatform.steps.some((step) => step.id === "desktop:cargo-test"));
});

test("CLI --dry-run and --help exit cleanly without executing build commands; bad flags fail", () => {
  const dryRun = spawnSync(process.execPath, [cli, "--mode", "push", "--base", "HEAD", "--dry-run"], {
    encoding: "utf8",
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /Local preflight \(push, dry-run\)/);
  assert.match(dryRun.stdout, /Selected lanes:/);
  assert.match(dryRun.stdout, /Planned steps:/);

  const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--mode <push\|merge>/);

  const bad = spawnSync(process.execPath, [cli, "--mode", "bogus"], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Invalid --mode value/);
});
