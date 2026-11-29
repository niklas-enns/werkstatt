import { query, type CanUseTool, type HookJSONOutput, type Options, type PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { isAbsolute, relative, resolve } from "node:path";
import { loadAgents } from "./agents.js";
import { guard } from "./guard.js";
import { READ_ONLY, summarize, type SessionOptions } from "./session.js";
import { prompt } from "./terminal.js";

export interface ConversationResult {
  outcome: string;
  costUsd: number;
}

/** The reason to deny a tool call outright, or null to leave it to the permission mode. */
export type Rules = (tool: string, input: Record<string, unknown>) => string | null;

/** How a conversation decides tool calls. */
export interface Permissions {
  /** Asked for AskUserQuestion and for every call the permission mode leaves open. */
  canUseTool: CanUseTool;
  /**
   * "default": canUseTool decides every call that isn't read-only. "auto": a classifier model
   * decides and falls back to canUseTool when it can't (where auto mode is unavailable, the
   * SDK behaves like "default").
   */
  mode?: Extract<PermissionMode, "default" | "auto">;
  /** Hard rules, checked in a PreToolUse hook on every call – in auto mode too, which skips canUseTool. */
  rules?: Rules;
}

/**
 * An agent session the user takes turns with in the terminal: the agent works and asks
 * (AskUserQuestion goes through canUseTool), the user replies in free text, and an empty
 * reply ends the conversation. Read-only shell commands are allowed; the permission mode
 * decides every other tool call – including Read, since a bare "Read" rule would bypass it.
 */
export async function converse(
  root: string,
  agent: string,
  firstMessage: string,
  permissions: Permissions,
  options: SessionOptions,
): Promise<ConversationResult> {
  const report = (text: string) => console.log(`  ! ${text}`);
  const hooks = guard(root, { stop: false }, report);
  if (permissions.rules) hooks.PreToolUse = [...(hooks.PreToolUse ?? []), { hooks: [enforce(permissions.rules, report)] }];
  const result: ConversationResult = { outcome: "no_result", costUsd: 0 };
  let sessionId: string | undefined;
  let message = firstMessage;

  while (message) {
    const sdkOptions: Options = {
      cwd: root,
      agent,
      agents: loadAgents(),
      hooks,
      settingSources: ["project", "local"],
      permissionMode: permissions.mode ?? "default",
      allowedTools: READ_ONLY.filter((tool) => tool !== "Read"),
      canUseTool: permissions.canUseTool,
      model: options.model,
      maxBudgetUsd: options.maxBudgetUsd,
      maxTurns: options.maxTurns,
      resume: sessionId,
    };
    for await (const m of query({ prompt: message, options: sdkOptions })) {
      if (m.type === "assistant" && m.parent_tool_use_id === null) {
        for (const block of m.message.content) {
          if (block.type === "text" && block.text.trim()) console.log(`\n${block.text.trim()}`);
          if (block.type === "tool_use" && block.name !== "AskUserQuestion") {
            console.log(`  · ${block.name} ${summarize(block.input)}`);
          }
        }
      }
      if (m.type === "result") {
        sessionId = m.session_id;
        result.outcome = m.subtype;
        result.costUsd += m.total_cost_usd;
      }
    }
    if (result.outcome !== "success") break;
    message = await prompt("\nYour reply (empty to finish) > ");
  }
  return result;
}

/** A PreToolUse hook that denies what the rules deny and leaves everything else to the permission mode. */
function enforce(rules: Rules, report: (text: string) => void) {
  return async (input: unknown): Promise<HookJSONOutput> => {
    const { tool_name, tool_input } = input as { tool_name?: string; tool_input?: unknown };
    const reason = rules(tool_name ?? "", (tool_input ?? {}) as Record<string, unknown>);
    if (!reason) return {};
    report(`denied ${tool_name}: ${reason}`);
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
  };
}

/** The path of a file tool call, resolved against root. */
export function targetPath(root: string, input: Record<string, unknown>): string {
  return resolve(root, String(input.file_path ?? ""));
}

/** True if path lies strictly inside dir. */
export function inside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}
