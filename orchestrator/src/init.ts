import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { converse, inside, targetPath, type ConversationResult, type Rules } from "./conversation.js";
import { PACKAGE_ROOT, Project } from "./project.js";
import type { SessionOptions } from "./session.js";
import { askQuestions, prompt, type Question } from "./terminal.js";
import * as ui from "./ui.js";

export interface InitResult extends ConversationResult {
  /** What's wrong with the setup after the session; empty if it is complete. */
  problems: string[];
  verify?: { ok: boolean; output: string };
}

/** The user's answer to a shell command the agent wants to run. */
export interface Approval {
  allow: boolean;
  /** Allow this exact command for the rest of the session. */
  always?: boolean;
  /** Why not, passed on to the agent. */
  reason?: string;
}

const TEMPLATES = join(PACKAGE_ROOT, "templates");

export interface InitOptions extends SessionOptions {
  /** Ask about every shell command that isn't read-only instead of letting auto mode decide. */
  ask?: boolean;
}

/**
 * Sets up a project in the terminal. The agent may write inside the project but never
 * replace an existing file. Shell commands are decided by auto mode, which asks the user
 * when it can't decide – or, with ask, every command that isn't read-only needs the
 * user's approval. Afterwards the orchestrator checks the setup itself and runs verify.
 */
export async function init(root: string, description: string, options: InitOptions): Promise<InitResult> {
  const rules = initRules(root);
  const permissions = { canUseTool: decide(rules, approveInTerminal), mode: options.ask ? "default" : "auto", rules } as const;
  const result = await converse(root, "initializer", initPrompt(description), permissions, options);
  const { project, problems } = checkSetup(root);
  return { ...result, problems, verify: await project?.verify() };
}

function initPrompt(description: string): string {
  const template = (name: string) => readFileSync(join(TEMPLATES, name), "utf8");
  return `Set up this project for werkstatt.

Description from the user: ${description || "(none)"}

Template for AGENTS.md:

${template("agents-template.md")}

Template for werkstatt.json:

${template("werkstatt-template.json")}`;
}

const TOOLS = ["Read", "AskUserQuestion", "Write", "Edit", "Bash"];

/**
 * What the initializer may never do, whatever the permission mode: use other tools, write
 * outside the project or into .git/ or .werkstatt/, or replace a file it didn't create.
 */
export function initRules(root: string): Rules {
  const written = new Set<string>();
  return (tool, input) => {
    if (!TOOLS.includes(tool)) return `${tool} is not available during setup.`;
    if (tool !== "Write" && tool !== "Edit") return null;
    const path = targetPath(root, input);
    if (!inside(root, path) || [".git", ".werkstatt"].some((dir) => inside(join(root, dir), path))) {
      return "Only files inside the project may be written, not in .git/ or .werkstatt/.";
    }
    if (tool === "Write" && existsSync(path) && !written.has(path)) {
      return `${path} already exists – don't replace it, add to it with Edit.`;
    }
    if (tool === "Write") written.add(path);
    return null;
  };
}

/**
 * Answers AskUserQuestion and asks the user about shell commands. Checks the rules again,
 * so it is safe on its own; the hook that enforces them in auto mode runs first.
 */
export function decide(rules: Rules, approve: (command: string) => Promise<Approval>): CanUseTool {
  const approved = new Set<string>();
  return async (tool, input) => {
    const reason = rules(tool, input);
    if (reason) return { behavior: "deny", message: reason };
    if (tool === "AskUserQuestion") {
      const answers = await askQuestions(input.questions as Question[]);
      return { behavior: "allow", updatedInput: { ...input, answers } };
    }
    if (tool === "Bash") {
      const command = String(input.command ?? "");
      if (approved.has(command)) return { behavior: "allow", updatedInput: input };
      const answer = await approve(command);
      if (!answer.allow) {
        return { behavior: "deny", message: `The user declined this command${answer.reason ? `: ${answer.reason}` : "."}` };
      }
      if (answer.always) approved.add(command);
    }
    return { behavior: "allow", updatedInput: input };
  };
}

async function approveInTerminal(command: string): Promise<Approval> {
  console.log(`\n${ui.yellow("?")} ${ui.bold("The agent wants to run:")}\n${ui.cyan(command.replace(/^/gm, "    "))}`);
  const answer = await prompt(`  ${ui.ask(ui.dim("[y] yes  [a] always for this command  [n] no – or type why not "))}`);
  const choice = answer.toLowerCase();
  if (choice === "y" || choice === "yes") return { allow: true };
  if (choice === "a") return { allow: true, always: true };
  return { allow: false, reason: choice === "n" || choice === "no" || !answer ? undefined : answer };
}

/** Checks what werkstatt needs to work in the project, without trusting the agent's report. */
export function checkSetup(root: string): { project?: Project; problems: string[] } {
  if (!existsSync(join(root, "werkstatt.json"))) return { problems: ["werkstatt.json is missing."] };
  let project: Project;
  try {
    project = Project.load(root);
  } catch (error) {
    return { problems: [`werkstatt.json can't be read: ${error instanceof Error ? error.message : error}`] };
  }
  const { specs, acceptanceTests, commands } = project.config;
  const problems: string[] = [];
  const setting = (name: string, value: unknown) => {
    if (typeof value !== "string" || !value.trim() || /<[^>]*>/.test(value)) {
      problems.push(`werkstatt.json: "${name}" is not set.`);
      return false;
    }
    return true;
  };
  for (const [name, dir] of [["specs", specs], ["acceptanceTests", acceptanceTests]] as const) {
    if (setting(name, dir) && !existsSync(join(root, dir))) problems.push(`The directory ${dir}/ ("${name}") is missing.`);
  }
  setting("commands.verify", commands?.verify);
  for (const [name, value] of [["commands.package", commands?.package], ["artifact", project.config.artifact]] as const) {
    if (typeof value === "string" && /<[^>]*>/.test(value)) problems.push(`werkstatt.json: "${name}" is not set – fill it in or set it to null.`);
  }
  if (!existsSync(join(root, "AGENTS.md"))) problems.push("AGENTS.md is missing.");
  const claude = join(root, "CLAUDE.md");
  if (!existsSync(claude) || !readFileSync(claude, "utf8").includes("@AGENTS.md")) {
    problems.push("CLAUDE.md doesn't import AGENTS.md (a line \"@AGENTS.md\").");
  }
  return problems.some((p) => p.includes("commands.verify")) ? { problems } : { project, problems };
}
