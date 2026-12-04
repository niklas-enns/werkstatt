import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Project } from "./project.js";
import { addDecisionsToSpec, run } from "./run.js";

const TEST = "tests/acceptance/Spec001FooTest.java";
let root: string;
let project: Project;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (path: string) => readFileSync(join(root, path), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "werkstatt-"));
  write("werkstatt.json", JSON.stringify({
    specs: "docs/specs", acceptanceTests: "tests/acceptance", commands: { verify: "true" },
  }));
  write("docs/specs/001-appointments.md", "---\nid: 001\ntitle: Appointments\nstatus: approved   # draft | approved\n---\n\n# 001\n");
  write(TEST, "original");
  project = Project.load(root);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("spec reads id, title and status from the front matter", () => {
  assert.deepEqual(project.spec("1"), { id: "001", path: "docs/specs/001-appointments.md", title: "Appointments", status: "approved" });
});

test("spec reads front matter with CRLF line endings", () => {
  write("docs/specs/002-crlf.md", "---\r\nid: 002\r\ntitle: Crlf\r\nstatus: draft\r\n---\r\n");
  assert.deepEqual(project.spec("002"), { id: "002", path: "docs/specs/002-crlf.md", title: "Crlf", status: "draft" });
});

test("acceptance tests are found by Spec<NNN> in the file name, ignoring case", () => {
  write("tests/acceptance/test_spec001_python.py", "");
  write("tests/acceptance/Spec002OtherTest.java", "");
  assert.deepEqual(project.acceptanceTests(project.spec("001")).sort(), [TEST, "tests/acceptance/test_spec001_python.py"]);
});

test("restore brings back changed and deleted files from the snapshot", () => {
  const snapshot = project.snapshot([TEST]);
  assert.deepEqual(project.restore(snapshot), []);
  write(TEST, "changed");
  assert.deepEqual(project.restore(snapshot), [TEST]);
  assert.equal(read(TEST), "original");
  rmSync(join(root, "tests"), { recursive: true });
  assert.deepEqual(project.restore(snapshot), [TEST]);
  assert.equal(read(TEST), "original");
});

test("lock locks new acceptance tests once, without .gitkeep", () => {
  write("tests/acceptance/.gitkeep", "");
  assert.deepEqual(project.lock(), [TEST]);
  assert.deepEqual(project.lock(), []);
  assert.deepEqual(project.locks(), { locked: [TEST], tampered: [] });
});

test("the lock format is a manifest of sha256 digests plus copies of the files", () => {
  project.lock();
  assert.deepEqual(JSON.parse(read(".werkstatt/locks/manifest.json")), {
    [TEST]: "0682c5f2076f099c34cfdd15a9e063849ed437a49677e6fcc5b4198c76575be5",
  });
  assert.equal(read(`.werkstatt/locks/files/${TEST}`), "original");
});

test("changed and deleted locked tests are tampered, and restored from the locked copy", () => {
  project.lock();
  write(TEST, "changed");
  assert.deepEqual(project.locks().tampered, [TEST]);
  assert.deepEqual(project.restoreTampered(), [TEST]);
  assert.equal(read(TEST), "original");
  rmSync(join(root, TEST));
  assert.deepEqual(project.restoreTampered(), [TEST]);
  assert.equal(read(TEST), "original");
  assert.deepEqual(project.restoreTampered(), []);
});

test("unlock by part of the path, then lock again with the current content", () => {
  project.lock();
  assert.deepEqual(project.unlock("Spec001"), [TEST]);
  assert.deepEqual(project.unlock("Spec001"), []);
  write(TEST, "fixed by hand");
  assert.deepEqual(project.lock(), [TEST]);
  assert.deepEqual(project.locks().tampered, []);
  assert.equal(read(TEST), "fixed by hand");
});

test("discard unlocks and deletes test files", () => {
  project.lock();
  project.discard([TEST]);
  assert.deepEqual(project.locks().locked, []);
  assert.equal(existsSync(join(root, TEST)), false);
});

test("verify reports success, failure and the end of the output", async () => {
  assert.deepEqual(await project.verify(), { ok: true, output: "" });
  writeFileSync(join(root, "werkstatt.json"), JSON.stringify({
    specs: "docs/specs", acceptanceTests: "tests/acceptance", commands: { verify: "echo broken; exit 3" },
  }));
  const failed = await Project.load(root).verify();
  assert.equal(failed.ok, false);
  assert.match(failed.output, /broken/);
});

test("only the top of its own repository counts as a repository, and commitAll commits everything", () => {
  assert.equal(project.isRepository(), false);
  project.git("init", "-q");
  project.git("config", "user.name", "t");
  project.git("config", "user.email", "t@t");
  assert.equal(project.isRepository(), true);
  write("sub/werkstatt.json", "{}");
  assert.equal(new Project(join(root, "sub"), project.config).isRepository(), false);
  assert.match(project.commitAll("Set up"), /^[0-9a-f]{7,}$/);
  assert.deepEqual(project.dirtyFiles(), []);
  assert.equal(project.git("log", "--format=%s"), "Set up");
});

test("a run stops before any session if locked tests were changed", async () => {
  project.git("init", "-q");
  project.lock();
  write(TEST, "weakened");
  project.git("add", "-A");
  project.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  const record = await run(project, "001", { maxAttempts: 1, allowDirty: false, maxTurns: 1 });
  assert.equal(record.outcome, "aborted");
  assert.match(record.reason, /changed since they were locked:\n  tests\/acceptance\/Spec001FooTest.java/);
  assert.deepEqual(record.phases, []);
});

test("decisions are appended under a Decisions heading, later ones are skipped", () => {
  const spec = project.spec("001");
  addDecisionsToSpec(project, spec, [
    { question: "Round half up?", kind: "confirmed" },
    { question: "Reject negative amounts?", kind: "changed", text: "Yes, exit code 2." },
    { question: "Currency symbol?", kind: "later" },
  ]);
  addDecisionsToSpec(project, spec, [{ question: "Max amount?", kind: "changed", text: "1,000,000" }]);
  const text = read(spec.path);
  assert.equal(text.match(/## Decisions/g)?.length, 1);
  assert.match(text, /- Round half up\?\n  \*\*Decision \(\d{4}-\d{2}-\d{2}\):\*\* As implemented\./);
  assert.match(text, /Reject negative amounts\?\n  \*\*Decision .*:\*\* Yes, exit code 2\./);
  assert.match(text, /Max amount\?/);
  assert.doesNotMatch(text, /Currency symbol/);
});

test("the spec fingerprint ignores front matter and the Decisions section", () => {
  const spec = () => project.spec("001");
  write("docs/specs/001-appointments.md", "---\nid: 001\nstatus: draft\n---\n\n# 001\n\n## Rules\n\n1. A rule.\n");
  const original = project.specFingerprint(spec());
  write("docs/specs/001-appointments.md", "---\nid: 001\nstatus: approved\n---\n\n# 001\n\n## Rules\n\n1. A rule.\n\n## Decisions\n\n- Kept.\n");
  assert.equal(project.specFingerprint(spec()), original);
  write("docs/specs/001-appointments.md", "---\nid: 001\nstatus: approved\n---\n\n# 001\n\n## Decisions\n\n- Kept.\n\n## Rules\n\n1. A rule.\n");
  assert.equal(project.specFingerprint(spec()), original, "Decisions in the middle are skipped too");
  write("docs/specs/001-appointments.md", "---\nid: 001\nstatus: approved\n---\n\n# 001\n\n## Rules\n\n1. Another rule.\n");
  assert.notEqual(project.specFingerprint(spec()), original);
});

test("a spec counts as changed only after its derivation was recorded and its content changed", () => {
  const spec = () => project.spec("001");
  assert.equal(project.specChanged(spec()), false);
  project.recordDerivation(spec(), "abc123");
  assert.deepEqual(project.derivation(spec()), { fingerprint: project.specFingerprint(spec()), commit: "abc123" });
  assert.equal(project.specChanged(spec()), false);
  write("docs/specs/001-appointments.md", read("docs/specs/001-appointments.md") + "\n## Rules\n\n1. New rule.\n");
  assert.equal(project.specChanged(spec()), true);
  assert.ok(existsSync(join(root, ".werkstatt/locks/specs.json")));
});

const withPackage = (pkg: string | null, artifact: string | null) => {
  writeFileSync(join(root, "werkstatt.json"), JSON.stringify({
    specs: "docs/specs", acceptanceTests: "tests/acceptance", commands: { verify: "true", package: pkg }, artifact,
  }));
  return Project.load(root);
};

test("package builds the deliverable and finds it by its pattern", async () => {
  const result = await withPackage("mkdir -p target && touch target/app-1.0.jar target/app-1.0.pom", "target/*.jar").package();
  assert.deepEqual(result, { ok: true, output: "", artifacts: ["target/app-1.0.jar"] });
});

test("package reports a failing command and a missing artifact", async () => {
  const failed = await withPackage("echo nope; exit 1", "target/*.jar").package();
  assert.equal(failed?.ok, false);
  assert.match(failed?.output ?? "", /nope/);
  assert.deepEqual((await withPackage("true", "target/*.jar").package())?.artifacts, []);
});

test("without a package command there is nothing to package", async () => {
  assert.equal(await withPackage(null, null).package(), undefined);
});

test("artifact patterns match whole file names and escape regex characters", () => {
  mkdirSync(join(root, "build/libs"), { recursive: true });
  for (const name of ["app.jar", "app.jar.sha1", "appxjar", "app-plain.jar"]) writeFileSync(join(root, "build/libs", name), "");
  assert.deepEqual(project.matching("build/libs/app.jar"), ["build/libs/app.jar"]);
  assert.deepEqual(project.matching("build/libs/*.jar"), ["build/libs/app-plain.jar", "build/libs/app.jar"]);
});
