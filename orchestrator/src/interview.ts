import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { converse, inside, targetPath, type ConversationResult } from "./conversation.js";
import { PACKAGE_ROOT, type Project, type Spec } from "./project.js";
import type { SessionOptions } from "./session.js";
import { askQuestions, type Question } from "./terminal.js";

export interface InterviewResult extends ConversationResult {
  /** Spec files created or changed during the interview, relative to the project root. */
  specs: string[];
}

const TEMPLATE = join(PACKAGE_ROOT, "templates", "spec-template.md");

/**
 * Interviews the user in the terminal until a spec is written.
 * The orchestrator, not the agent, decides what may be written: Markdown in the spec directory.
 */
export async function interview(project: Project, idea: string, options: SessionOptions): Promise<InterviewResult> {
  const before = specFiles(project);
  const result = await converse(project.root, "interviewer", interviewPrompt(project, idea), { canUseTool: decide(project) }, options);
  const after = specFiles(project);
  const specs = [...after].filter(([path, mtime]) => before.get(path) !== mtime).map(([path]) => path).sort();
  return { ...result, specs };
}

export interface RevisionResult extends ConversationResult {
  /** True if the spec's content changed. */
  changed: boolean;
}

/**
 * Revises an existing spec by interviewing the user about what doesn't fit. Only that spec may
 * be written. A changed spec always ends up as draft, so the user approves the revision.
 */
export async function revise(project: Project, spec: Spec, problem: string, options: SessionOptions): Promise<RevisionResult> {
  const path = join(project.root, spec.path);
  const before = readFileSync(path, "utf8");
  const result = await converse(project.root, "interviewer", revisePrompt(project, spec, problem),
    { canUseTool: decide(project, spec.path) }, options);
  const after = existsSync(path) ? readFileSync(path, "utf8") : before;
  const changed = after !== before;
  if (changed) writeFileSync(path, toDraft(after));
  return { ...result, changed };
}

/** Sets the front matter's status to draft, keeping any comment after it. */
export function toDraft(text: string): string {
  return text.replace(/^(---\r?\n[\s\S]*?^status:[ \t]*)approved\b/m, "$1draft");
}

function revisePrompt(project: Project, spec: Spec, problem: string): string {
  return `Revise spec ${spec.id}: ${spec.path}

It has been implemented. What doesn't fit, according to the user:

${problem}

Change only this spec file – no new spec. Spec directory: ${project.config.specs}

Spec template:

${readFileSync(TEMPLATE, "utf8")}`;
}

function interviewPrompt(project: Project, idea: string): string {
  return `Specify this idea:

${idea}

Spec directory: ${project.config.specs}

Spec template:

${readFileSync(TEMPLATE, "utf8")}`;
}

/**
 * Answers AskUserQuestion in the terminal and allows writes only to Markdown in the spec directory –
 * or, with only, to that one spec file (relative to the project root).
 */
export function decide(project: Project, only?: string): CanUseTool {
  const specDir = resolve(project.root, project.config.specs);
  return async (tool, input) => {
    if (tool === "Read") return { behavior: "allow", updatedInput: input };
    if (tool === "AskUserQuestion") {
      const answers = await askQuestions(input.questions as Question[]);
      return { behavior: "allow", updatedInput: { ...input, answers } };
    }
    if (tool === "Write" || tool === "Edit") {
      const path = targetPath(project.root, input);
      if (only && path !== resolve(project.root, only)) {
        return { behavior: "deny", message: `Only the spec being revised may be written: ${only}` };
      }
      if (!inside(specDir, path) || !path.endsWith(".md")) {
        return { behavior: "deny", message: `Only Markdown files in ${project.config.specs}/ may be written.` };
      }
      if (!only && isApproved(path)) {
        return {
          behavior: "deny",
          message: `${relative(project.root, path)} is approved. Changing an approved spec is a revision: ` +
            "tell the user to run `werkstatt revise <id> \"<the change>\"` instead.",
        };
      }
      if (/^status:[ \t]*approved\b/m.test(String(input.content ?? input.new_string ?? ""))) {
        return { behavior: "deny", message: "Only the user approves a spec, by editing it themselves. Keep the status at draft." };
      }
      return { behavior: "allow", updatedInput: input };
    }
    return { behavior: "deny", message: `${tool} is not available in the interview.` };
  };
}

/** True if the file exists and its front matter says `status: approved`. */
function isApproved(path: string): boolean {
  if (!existsSync(path)) return false;
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, "utf8"))?.[1] ?? "";
  return /^status:[ \t]*approved\b/m.test(frontmatter);
}

/** Markdown files in the spec directory with their modification time. */
function specFiles(project: Project): Map<string, number> {
  const dir = join(project.root, project.config.specs);
  if (!existsSync(dir)) return new Map();
  return new Map(readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => [join(project.config.specs, name), statSync(join(dir, name)).mtimeMs]));
}
