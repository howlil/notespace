import assert from "node:assert/strict";
import { sep } from "node:path";
import test from "node:test";
import { parseTargetOption, resolveSidecarBuild } from "./prepare-desktop-sidecar.mjs";

test("resolves Windows x86_64 cross-compile target from Linux host with windowsgui and CGO disabled", () => {
  const build = resolveSidecarBuild("x86_64-pc-windows-msvc", "linux");
  assert.equal(build.targetTriple, "x86_64-pc-windows-msvc");
  assert.equal(build.isWindows, true);
  assert.equal(build.extension, ".exe");
  assert.equal(build.goos, "windows");
  assert.equal(build.goarch, "amd64");
  assert.deepEqual(build.goEnv, {
    GOOS: "windows",
    GOARCH: "amd64",
    CGO_ENABLED: "0",
  });
  assert.equal(build.needsChmod, false);
  assert.ok(
    build.outputPath.endsWith(`apps${sep}desktop${sep}src-tauri${sep}binaries${sep}notespace-server-x86_64-pc-windows-msvc.exe`),
    `unexpected outputPath: ${build.outputPath}`,
  );
  assert.deepEqual(build.goBuildArgs, [
    "-C",
    "apps/server",
    "build",
    "-ldflags",
    "-H=windowsgui",
    "-o",
    build.outputPath,
    "./cmd/notespace",
  ]);
});

test("resolves Windows gnu and arm64 targets with .exe and GUI subsystem flag", () => {
  const gnu = resolveSidecarBuild("x86_64-pc-windows-gnu", "linux");
  assert.equal(gnu.isWindows, true);
  assert.equal(gnu.extension, ".exe");
  assert.equal(gnu.goos, "windows");
  assert.equal(gnu.goarch, "amd64");
  assert.ok(gnu.goBuildArgs.includes("-H=windowsgui"));

  const arm64 = resolveSidecarBuild("aarch64-pc-windows-msvc", "darwin");
  assert.equal(arm64.isWindows, true);
  assert.equal(arm64.extension, ".exe");
  assert.equal(arm64.goos, "windows");
  assert.equal(arm64.goarch, "arm64");
  assert.deepEqual(arm64.goEnv, {
    GOOS: "windows",
    GOARCH: "arm64",
    CGO_ENABLED: "0",
  });
  assert.ok(arm64.goBuildArgs.includes("-H=windowsgui"));
  assert.ok(arm64.outputPath.endsWith("notespace-server-aarch64-pc-windows-msvc.exe"));
});

test("resolves Linux and macOS targets without .exe or windowsgui flag", () => {
  const linux = resolveSidecarBuild("x86_64-unknown-linux-gnu", "linux");
  assert.equal(linux.isWindows, false);
  assert.equal(linux.extension, "");
  assert.equal(linux.goos, "linux");
  assert.equal(linux.goarch, "amd64");
  assert.equal(linux.needsChmod, true);
  assert.ok(!linux.goBuildArgs.includes("-H=windowsgui"));
  assert.ok(linux.outputPath.endsWith("notespace-server-x86_64-unknown-linux-gnu"));

  const macArm = resolveSidecarBuild("aarch64-apple-darwin", "darwin");
  assert.equal(macArm.isWindows, false);
  assert.equal(macArm.extension, "");
  assert.equal(macArm.goos, "darwin");
  assert.equal(macArm.goarch, "arm64");
  assert.equal(macArm.needsChmod, true);
  assert.ok(!macArm.goBuildArgs.includes("-H=windowsgui"));
  assert.ok(macArm.outputPath.endsWith("notespace-server-aarch64-apple-darwin"));

  const macIntel = resolveSidecarBuild("x86_64-apple-darwin", "win32");
  assert.equal(macIntel.isWindows, false);
  assert.equal(macIntel.extension, "");
  assert.equal(macIntel.goos, "darwin");
  assert.equal(macIntel.goarch, "amd64");
  assert.equal(macIntel.needsChmod, false);
  assert.ok(!macIntel.goBuildArgs.includes("-H=windowsgui"));
  assert.ok(macIntel.outputPath.endsWith("notespace-server-x86_64-apple-darwin"));
});

test("rejects unknown or empty target triples", () => {
  for (const invalid of ["", "   ", null, undefined, "wasm32-unknown-unknown", "x86_64-pc-windows-msvc; rm -rf /"]) {
    assert.throws(() => resolveSidecarBuild(invalid, "linux"));
  }
});

test("parses --target CLI flag and NOTESPACE_SIDECAR_TARGET env fallback", () => {
  assert.equal(parseTargetOption(["--target", "x86_64-pc-windows-msvc"], {}), "x86_64-pc-windows-msvc");
  assert.equal(parseTargetOption(["--target=aarch64-apple-darwin"], {}), "aarch64-apple-darwin");
  assert.equal(parseTargetOption([], { NOTESPACE_SIDECAR_TARGET: "x86_64-pc-windows-msvc" }), "x86_64-pc-windows-msvc");
  assert.equal(
    parseTargetOption(["--target", "aarch64-pc-windows-msvc"], { NOTESPACE_SIDECAR_TARGET: "x86_64-pc-windows-msvc" }),
    "aarch64-pc-windows-msvc",
  );
  assert.equal(parseTargetOption([], {}), null);
  assert.throws(() => parseTargetOption(["--target"], {}));
  assert.throws(() => parseTargetOption(["--target="], {}));
  assert.throws(() => parseTargetOption(["--unknown"], {}));
});
