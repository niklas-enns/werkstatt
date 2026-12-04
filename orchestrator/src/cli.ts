#!/usr/bin/env node
import { parseArgs } from "node:util";
import { init, type InitOptions } from "./init.js";
import { interview, revise } from "./interview.js";
import { Project } from "./project.js";
import { run, type Decision, type RunRecord } from "./run.js";
import type { SessionOptions } from "./session.js";
import { closeTerminal, prompt } from "./terminal.js";
import * as ui from "./ui.js";

const USAGE = `Usage:
  werkstatt init [description] [options]  set up the project, asking you where needed
  werkstatt spec <idea> [options]         write a spec by interviewing you
  werkstatt run <spec-id> [options]       implement a spec
  werkstatt revise <spec-id> <problem>    change an implemented spec by interviewing you
  werkstatt status                        show locked acceptance tests
  werkstatt unlock <path-part>...         unlock acceptance tests (humans only)

\`run\` takes an approved spec all the way through on its own: derive acceptance tests
(unless they exist), implement, verify and review – each in its own agent session.
If the spec changed since its tests were derived, they are derived again. Never commits.

Options:
  --project <dir>       project directory (default: current directory)
  --budget <usd>        cost limit per session in USD
  --max-turns <n>       turn limit per session (default: 150)
  --model <id>          model for all sessions

Options for init:
  --ask                 ask before every shell command that isn't read-only
                        (default: auto mode decides and asks only when unsure)

Options for run:
  --attempts <n>        implementation attempts (default: 2)
  --allow-dirty         start even with uncommitted changes`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: "string", default: process.cwd() },
      attempts: { type: "string", default: "2" },
      budget: { type: "string" },
      "max-turns": { type: "string", default: "150" },
      model: { type: "string" },
      "allow-dirty": { type: "boolean", default: false },
      ask: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, argument] = positionals;
  if (command === "status") return status(Project.load(values.project));
  if (command === "unlock") return unlock(Project.load(values.project), positionals.slice(1));
  const needs = command === "init" ? 0 : command === "revise" ? 2 : 1;
  if (values.help || !["init", "spec", "run", "revise"].includes(command) || positionals.length - 1 < needs) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 2);
  }

  const session = {
    maxBudgetUsd: values.budget === undefined ? undefined : positive("budget", values.budget, false),
    maxTurns: positive("max-turns", values["max-turns"], true),
    model: values.model,
  };
  if (command === "init") return setUp(values.project, positionals.slice(1).join(" "), { ...session, ask: values.ask });
  const project = Project.load(values.project);
  if (command === "spec") return spec(project, positionals.slice(1).join(" "), session);
  if (command === "revise") return revision(project, argument, positionals.slice(2).join(" "), session);

  const options = {
    ...session,
    maxAttempts: positive("attempts", values.attempts, true),
    allowDirty: values["allow-dirty"],
    decide: process.stdin.isTTY ? askUser : undefined,
  };
  const record = await run(project, argument, options);

  summarizeRun(project, record);
  process.exit(record.outcome === "done" ? 0 : 1);
}

/** The end of a run: outcome, cost and time, then what the user needs next. */
function summarizeRun(project: Project, record: RunRecord) {
  const ms = Date.parse(record.finishedAt ?? record.startedAt) - Date.parse(record.startedAt);
  const detail = `${ui.cost(record.costUsd)} · ${ui.duration(ms)}`;
  const name = `Spec ${record.spec}`;
  console.log();
  if (record.outcome === "done") ui.done(`${name} done`, detail, false);
  else ui.failed(`${name} ${record.outcome}`, detail, false);

  const rows: [string, string][] = [];
  const review = [...record.phases].reverse().find((p) => p.name.startsWith("review-"))?.note;
  if (record.outcome !== "done") ui.block(record.reason);
  else if (review) rows.push(["Review", review]);
  const decided = record.decisions.filter((d) => d.kind !== "later");
  if (decided.length) rows.push(["Decisions", `${decided.length} recorded in ${project.spec(record.spec).path}`]);
  if (record.openQuestions.length) rows.push(["Open", record.openQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n")]);
  if (record.artifacts?.length) rows.push(["Artifact", record.artifacts.join("\n")]);
  if (record.changedFiles.length) {
    rows.push(["Changed", ui.dim(record.changedFiles.map((line) => line.trim()).join("\n"))]);
    if (record.outcome === "done") rows.push(["Next", "review the diff and commit"]);
  }
  if (rows.length) {
    if (record.outcome !== "done") console.log();
    ui.facts(rows);
  }
}

async function setUp(root: string, description: string, options: InitOptions) {
  requireTerminal("init");
  ui.title("werkstatt init", description);
  const result = await init(root, description, options);
  closeTerminal();

  console.log();
  if (result.problems.length) {
    ui.failed("Setup not complete", ui.cost(result.costUsd), false);
    ui.block(result.problems.map((p) => `- ${p}`).join("\n"));
    ui.facts([["Next", "run werkstatt init again, or fix it by hand"]]);
    process.exit(1);
  }
  const ok = result.outcome === "success" && result.verify?.ok;
  if (ok) ui.done("Project set up", ui.cost(result.costUsd), false);
  else ui.failed(result.outcome === "success" ? "Project set up, but verify is red" : `Session ended with ${result.outcome}`,
    ui.cost(result.costUsd), false);
  if (result.verify && !result.verify.ok) ui.block(ui.dim(result.verify.output.split("\n").slice(-20).join("\n")));
  const committed = await offerCommit(Project.load(root));
  closeTerminal();
  ui.facts([["Next", committed ? 'werkstatt spec "<your first feature>"'
    : 'review the changes and commit, then werkstatt spec "<your first feature>"']]);
  process.exit(ok ? 0 : 1);
}

/** Shows what the setup changed and commits it if the user wants to; true if nothing is left to commit. */
async function offerCommit(project: Project): Promise<boolean> {
  if (!project.isRepository()) {
    ui.note("The project is not the top of its own git repository – not offering to commit.");
    return false;
  }
  const files = project.dirtyFiles().map((line) => line.slice(3));
  if (!files.length) return true;
  console.log(`\n${ui.cyan("?")} ${ui.bold(`Commit the ${files.length} changed file(s)?`)}`);
  for (const file of files.slice(0, 30)) console.log(ui.dim(`    ${file}`));
  if (files.length > 30) console.log(ui.dim(`    … and ${files.length - 30} more`));
  const answer = (await prompt(`  ${ui.ask(ui.dim("[y/N] "))}`)).toLowerCase();
  if (answer !== "y" && answer !== "yes") return false;
  try {
    ui.done(`Committed ${project.commitAll("Set up project with werkstatt")}`);
    return true;
  } catch (error) {
    ui.failed("Commit failed – commit by hand");
    ui.block(ui.dim(String(error instanceof Error ? error.message : error)));
    return false;
  }
}

async function spec(project: Project, idea: string, options: SessionOptions) {
  requireTerminal("spec");
  ui.title("werkstatt spec", idea);
  const result = await interview(project, idea, options);
  closeTerminal();

  console.log();
  if (!result.specs.length) {
    ui.skipped("No spec written", ui.cost(result.costUsd), false);
    ui.facts([["Hint", 'if the idea changes an existing spec: werkstatt revise <id> "<the change>"']]);
    process.exit(1);
  }
  const outcome = result.outcome === "success" ? "" : ` – the interview ended with ${result.outcome}`;
  ui.done(`Spec written${outcome}`, ui.cost(result.costUsd), false);
  ui.facts([
    ["Spec", result.specs.join("\n")],
    ["Next", "review it, set status: approved, commit\nthen werkstatt run <number>"],
  ]);
  process.exit(result.outcome === "success" ? 0 : 1);
}

async function revision(project: Project, id: string, problem: string, options: SessionOptions) {
  requireTerminal("revise");
  const spec = project.spec(id);
  ui.title(`werkstatt revise ${spec.id}`, spec.title);
  const dirty = project.dirtyFiles();
  if (dirty.length) {
    console.log();
    ui.failed("Uncommitted changes – commit first (e.g. the current implementation), so the revision stays a change of its own", "", false);
    ui.block(ui.dim(dirty.join("\n")));
    process.exit(2);
  }
  // Tests derived before werkstatt recorded spec versions: the committed spec is what they check.
  if (project.acceptanceTests(spec).length && !project.derivation(spec)) project.recordDerivation(spec, project.head());
  const result = await revise(project, spec, problem, options);
  closeTerminal();

  console.log();
  if (!result.changed) {
    ui.skipped(`${spec.path} was not changed`, ui.cost(result.costUsd), false);
    process.exit(1);
  }
  const outcome = result.outcome === "success" ? "" : ` – the interview ended with ${result.outcome}`;
  ui.done(`Spec revised, back to draft${outcome}`, ui.cost(result.costUsd), false);
  ui.facts([
    ["Spec", spec.path],
    ["Next", `review the change: git diff -- ${spec.path}\nset status: approved, commit\nwerkstatt run ${spec.id} – derives the tests again and adapts the code`],
  ]);
  process.exit(result.outcome === "success" ? 0 : 1);
}

function status(project: Project) {
  const { locked, tampered } = project.locks();
  ui.title("werkstatt status", project.root);
  console.log();
  if (!locked.length) ui.skipped("No locked acceptance tests", "", false);
  for (const path of locked) {
    if (tampered.includes(path)) ui.failed(`${path}  ${ui.red("changed since locked")}`, "", false);
    else console.log(`${ui.dim("🔒")} ${path}`);
  }
}

function unlock(project: Project, parts: string[]) {
  if (!parts.length) {
    console.error("Usage: werkstatt unlock <path or part of a name>...");
    process.exit(2);
  }
  const unlocked = project.unlock(...parts);
  for (const path of unlocked) ui.done(`unlocked ${path}`, "", false);
  if (!unlocked.length) ui.skipped("Nothing found", "", false);
}

function requireTerminal(command: string) {
  if (!process.stdin.isTTY) {
    console.error(`werkstatt ${command} talks with you – it needs a terminal to ask you questions.`);
    process.exit(2);
  }
}

function positive(option: string, value: string, integer: boolean): number {
  const n = Number(value);
  if (!(n > 0) || (integer && !Number.isInteger(n))) {
    console.error(`--${option} expects ${integer ? "a whole number" : "a number"} greater than 0, not "${value}".`);
    process.exit(2);
  }
  return n;
}

async function askUser(questions: string[]): Promise<Decision[]> {
  console.log();
  ui.note(`The review passed but leaves ${questions.length} question(s) open that the spec doesn't settle.`);
  const decisions: Decision[] = [];
  for (const [i, question] of questions.entries()) {
    console.log(`\n${ui.cyan("?")} ${ui.bold(question)}  ${ui.dim(`${i + 1}/${questions.length}`)}`);
    let choice = "";
    while (!["k", "c", "l"].includes(choice)) {
      choice = (await prompt(`  ${ui.ask(ui.dim("[k] keep as implemented  [c] decide differently  [l] later "))}`)).toLowerCase();
    }
    if (choice === "k") decisions.push({ question, kind: "confirmed" });
    if (choice === "l") decisions.push({ question, kind: "later" });
    if (choice === "c") {
      let text = "";
      while (!text) text = await prompt(`  ${ui.ask(ui.dim("Your decision "))}`);
      decisions.push({ question, kind: "changed", text });
    }
  }
  closeTerminal();
  return decisions;
}

main().catch((error) => {
  ui.failed(String(error instanceof Error ? error.message : error), "", false);
  process.exit(1);
});
