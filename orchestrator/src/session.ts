import { query, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { loadAgents } from "./agents.js";
import { guard } from "./guard.js";
import type { Project } from "./project.js";
import * as ui from "./ui.js";

export interface SessionOptions {
  model?: string;
  maxBudgetUsd?: number;
  maxTurns?: number;
}

/** What distinguishes the phases: who works, with which tools, in which mode. */
export interface Role {
  /** Agent for the main thread; its definition in agents/ says how the phase works. */
  agent: string;
  tools: string[];
  /** The session may only end once verify is green. */
  verifyGate?: boolean;
  /** JSON schema the session's final answer must match. */
  outputSchema?: Record<string, unknown>;
}

export interface SessionResult {
  sessionId: string | null;
  outcome: string;
  costUsd: number;
  turns: number;
  durationMs: number;
  finalText: string;
  structured?: unknown;
}

export const READ_ONLY = [
  "Read",
  ...["status", "diff", "log", "show", "ls-files"].map((cmd) => `Bash(git ${cmd} *)`),
  "Bash(ls *)", "Bash(cat *)", "Bash(find *)", "Bash(grep *)", "Bash(head *)", "Bash(tail *)",
];

/** Read-only shell plus file edits, the verify command and its build tool. */
function writing(project: Project): string[] {
  const verify = project.config.commands.verify;
  const program = verify.split(/\s+/)[0];
  return [...READ_ONLY, "Write", "Edit", `Bash(${verify})`, `Bash(${program} *)`];
}

export function testWriter(project: Project, outputSchema: Record<string, unknown>): Role {
  return { agent: "test-writer", tools: writing(project), outputSchema };
}

export function implementer(project: Project): Role {
  return { agent: "implementer", tools: writing(project), verifyGate: true };
}

export function reviewer(outputSchema: Record<string, unknown>): Role {
  return { agent: "reviewer", tools: READ_ONLY, outputSchema };
}

/** Runs one phase's agent session; its steps are shown under the phase the caller started. */
export async function runSession(
  project: Project,
  prompt: string,
  role: Role,
  options: SessionOptions,
): Promise<SessionResult> {
  const started = Date.now();
  let result: SessionResult = {
    sessionId: null, outcome: "no_result", costUsd: 0, turns: 0, durationMs: 0, finalText: "",
  };

  const sdkOptions: Options = {
    cwd: project.root,
    agent: role.agent,
    agents: loadAgents(),
    hooks: guard(project.root, { stop: true, verifyGate: role.verifyGate }, ui.warn),
    settingSources: ["project", "local"],
    // Nobody is there to answer a permission prompt: anything not listed is denied.
    permissionMode: "dontAsk",
    allowedTools: role.tools,
    model: options.model,
    maxBudgetUsd: options.maxBudgetUsd,
    maxTurns: options.maxTurns,
  };
  if (role.outputSchema) sdkOptions.outputFormat = { type: "json_schema", schema: role.outputSchema };

  for await (const message of query({ prompt, options: sdkOptions })) {
    report(message, project.root);
    if (message.type === "result") {
      result = {
        sessionId: message.session_id,
        outcome: message.subtype,
        costUsd: message.total_cost_usd,
        turns: message.num_turns,
        durationMs: Date.now() - started,
        finalText: message.subtype === "success" ? message.result : "",
        structured: message.subtype === "success" ? message.structured_output : undefined,
      };
    }
  }
  return result;
}

function report(message: SDKMessage, root: string) {
  if (message.type === "assistant" && message.parent_tool_use_id === null) {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text.trim()) ui.step(block.text);
      if (block.type === "tool_use" && block.name !== "StructuredOutput") ui.tool(block.name, summarize(block.input, root));
    }
  }
}

/** The gist of a tool call: its command or path – relative to root if it lies inside. */
export function summarize(input: unknown, root?: string): string {
  if (typeof input !== "object" || input === null) return "";
  const record = input as Record<string, unknown>;
  let value = String(record.command ?? record.file_path ?? record.pattern ?? "").split("\n")[0];
  if (root && value.startsWith(`${root.replace(/\/+$/, "")}/`)) value = value.slice(root.replace(/\/+$/, "").length + 1);
  return value.slice(0, 100);
}
