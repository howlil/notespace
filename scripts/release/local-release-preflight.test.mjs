import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  evaluateLocalReleaseReadiness,
  parseGitHubRepo,
  parseReleasePreflightArgs,
  parseRemoteTags,
} from "./local-release-preflight.mjs";

const cli = fileURLToPath(new URL("./local-release-preflight.mjs", import.meta.url));
const shaA = "a".repeat(40);
const shaB = "b".repeat(40);
const tagObjSha = "c".repeat(40);

test("parseGitHubRepo extracts owner/repo from HTTPS and SSH GitHub remotes", () => {
  assert.equal(parseGitHubRepo("https://github.com/howlil/notespace"), "howlil/notespace");
  assert.equal(parseGitHubRepo("https://github.com/howlil/notespace.git"), "howlil/notespace");
  assert.equal(parseGitHubRepo("git@github.com:howlil/notespace.git"), "howlil/notespace");
  assert.equal(parseGitHubRepo("ssh://git@github.com/howlil/notespace.git"), "howlil/notespace");
  assert.equal(parseGitHubRepo("https://example.com/foo/bar.git"), null);
});

test("parseRemoteTags prefers dereferenced annotated tag commit SHAs over tag object SHAs", () => {
  const parsed = parseRemoteTags([
    `${shaA}\trefs/tags/v1.0.0`,
    `${tagObjSha}\trefs/tags/v1.0.1`,
    `${shaB}\trefs/tags/v1.0.1^{}`,
    `${shaA}\trefs/tags/v1.0.2^{}`,
    `${tagObjSha}\trefs/tags/v1.0.2`,
  ].join("\n"));

  assert.deepEqual(parsed, {
    "v1.0.0": shaA,
    "v1.0.1": shaB,
    "v1.0.2": shaA,
  });
});

test("parseReleasePreflightArgs parses valid flags and rejects malformed arguments", () => {
  assert.deepEqual(parseReleasePreflightArgs([]), {
    mode: "desktop-stable",
    bump: "patch",
    version: "",
    repo: "",
    help: false,
  });

  assert.deepEqual(
    parseReleasePreflightArgs(["--mode", "image", "--version=v1.2.3", "--repo", "howlil/notespace"]),
    {
      mode: "image",
      bump: "patch",
      version: "v1.2.3",
      repo: "howlil/notespace",
      help: false,
    },
  );

  for (const bad of [
    ["--mode"],
    ["--bump"],
    ["--version"],
    ["--repo", "not-a-repo"],
    ["--unknown"],
  ]) {
    assert.throws(() => parseReleasePreflightArgs(bad), JSON.stringify(bad));
  }
});

test("evaluateLocalReleaseReadiness rejects invalid mode, bump, and malformed version inputs", () => {
  const base = {
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
  };

  for (const invalid of [
    { mode: "unknown" },
    { mode: "desktop-beta" },
    { mode: "desktop-stable", bump: "skip" },
    { mode: "desktop-stable", version: "1.2.3-rc.1" },
    { mode: "desktop-stable", version: "1.2.3; echo bad" },
    { mode: "desktop-stable-resume" },
    { mode: "desktop-stable-resume", version: "1.0.4" },
    { mode: "desktop-stable-resume", version: "v1.0.4", bump: "minor" },
    { mode: "image", bump: "minor" },
    { mode: "image", version: "1.0.4" },
    { mode: "image", version: "v1.0.4-beta.1" },
  ]) {
    assert.throws(() => evaluateLocalReleaseReadiness({ ...base, ...invalid }), JSON.stringify(invalid));
  }
});

test("desktop-stable happy path resolves next version and produces exact gh workflow run command", () => {
  const result = evaluateLocalReleaseReadiness({
    mode: "desktop-stable",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    ciSource: "push",
    remoteTags: { "v1.0.0": shaB, "v1.0.1": shaB },
    existingReleases: [{ tagName: "v1.0.0", isDraft: false, isPrerelease: false }],
    bump: "patch",
    version: "",
  });

  assert.equal(result.ready, true);
  assert.equal(result.target, "desktop");
  assert.equal(result.resolvedTag, "v1.0.2");
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.command, "gh workflow run release.yml --ref master -f mode=desktop-stable -f bump=patch");
  assert.equal(result.checks.every((check) => check.ok), true);

  const explicit = evaluateLocalReleaseReadiness({
    mode: "desktop-stable",
    branch: "feat/workspace-hierarchy",
    dirtyCount: 0,
    headSha: shaB,
    originMasterSha: shaA,
    ciPassed: true,
    ciSource: "candidate",
    remoteTags: { "v1.0.0": shaB },
    existingReleases: [{ tagName: "v1.0.0", isDraft: false, isPrerelease: false }],
    version: "v1.2.0",
  });
  assert.equal(explicit.ready, true);
  assert.equal(explicit.resolvedTag, "v1.2.0");
  assert.equal(explicit.warnings.length, 1);
  assert.match(explicit.warnings[0], /feat\/workspace-hierarchy/);
  assert.match(explicit.warnings[0], /origin\/master/);
  assert.equal(explicit.command, "gh workflow run release.yml --ref master -f mode=desktop-stable -f version=v1.2.0");
});

test("desktop-stable blocks on dirty tree, master mismatch, failed CI, or version collision", () => {
  const blocked = evaluateLocalReleaseReadiness({
    mode: "desktop-stable",
    branch: "master",
    dirtyCount: 3,
    headSha: shaB,
    originMasterSha: shaA,
    ciPassed: false,
    remoteTags: { "v1.0.2": shaA },
    existingReleases: [{ tagName: "v1.0.1", isDraft: false, isPrerelease: false }],
    version: "v1.0.2",
  });

  assert.equal(blocked.ready, false);
  assert.equal(blocked.checks.find((c) => c.name === "working-tree")?.ok, false);
  assert.equal(blocked.checks.find((c) => c.name === "branch-sync")?.ok, false);
  assert.equal(blocked.checks.find((c) => c.name === "exact-head-ci")?.ok, false);
  assert.equal(blocked.checks.find((c) => c.name === "version-readiness")?.ok, false);
  assert.equal(blocked.errors.length, 4);
});

test("desktop-stable-resume requires existing tag at origin/master with no existing GitHub Release", () => {
  const ok = evaluateLocalReleaseReadiness({
    mode: "desktop-stable-resume",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    ciSource: "push",
    remoteTags: { "v1.0.4": shaA },
    existingReleases: [{ tagName: "v1.0.3", isDraft: false, isPrerelease: false }],
    version: "v1.0.4",
  });
  assert.equal(ok.ready, true);
  assert.equal(ok.resolvedTag, "v1.0.4");
  assert.equal(ok.command, "gh workflow run release.yml --ref master -f mode=desktop-stable-resume -f version=v1.0.4");

  const missingTag = evaluateLocalReleaseReadiness({
    mode: "desktop-stable-resume",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    remoteTags: {},
    existingReleases: [],
    version: "v1.0.4",
  });
  assert.equal(missingTag.ready, false);
  assert.match(missingTag.errors[0], /does not exist on origin/);

  const wrongSha = evaluateLocalReleaseReadiness({
    mode: "desktop-stable-resume",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    remoteTags: { "v1.0.4": shaB },
    existingReleases: [],
    version: "v1.0.4",
  });
  assert.equal(wrongSha.ready, false);
  assert.match(wrongSha.errors[0], /does not point to origin\/master/);

  const alreadyPublished = evaluateLocalReleaseReadiness({
    mode: "desktop-stable-resume",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    remoteTags: { "v1.0.4": shaA },
    existingReleases: [{ tagName: "v1.0.4", isDraft: false, isPrerelease: false }],
    version: "v1.0.4",
  });
  assert.equal(alreadyPublished.ready, false);
  assert.match(alreadyPublished.errors[0], /already exists/);
});

test("image mode targets image CI and validates optional immutable source tag at origin/master", () => {
  const shaOnly = evaluateLocalReleaseReadiness({
    mode: "image",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    ciSource: "push",
    remoteTags: {},
    existingReleases: [],
    version: "",
  });
  assert.equal(shaOnly.ready, true);
  assert.equal(shaOnly.target, "image");
  assert.equal(shaOnly.command, "gh workflow run release.yml --ref master -f mode=image");

  const taggedOk = evaluateLocalReleaseReadiness({
    mode: "image",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    ciSource: "candidate",
    remoteTags: { "v1.0.4": shaA },
    existingReleases: [{ tagName: "v1.0.4", isDraft: false, isPrerelease: false }],
    version: "v1.0.4",
  });
  assert.equal(taggedOk.ready, true);
  assert.equal(taggedOk.command, "gh workflow run release.yml --ref master -f mode=image -f version=v1.0.4");

  const taggedWrongSha = evaluateLocalReleaseReadiness({
    mode: "image",
    branch: "master",
    dirtyCount: 0,
    headSha: shaA,
    originMasterSha: shaA,
    ciPassed: true,
    remoteTags: { "v1.0.4": shaB },
    existingReleases: [],
    version: "v1.0.4",
  });
  assert.equal(taggedWrongSha.ready, false);
  assert.match(taggedWrongSha.errors[0], /does not point to origin\/master/);
});

test("CLI --help exits 0 and invalid mode fails before any network call", () => {
  const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Never executes `gh workflow run`/);

  const badMode = spawnSync(process.execPath, [cli, "--mode", "desktop-beta"], { encoding: "utf8" });
  assert.notEqual(badMode.status, 0);
  assert.match(badMode.stderr, /Invalid release mode/);
});
