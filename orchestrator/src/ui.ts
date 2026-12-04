/**
 * Terminal output in one style: a title, phases as headed blocks with the agent's steps
 * indented below, and a status line per phase. Colors only when writing to a terminal and
 * NO_COLOR isn't set (FORCE_COLOR forces them).
 */

const useColor = process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== "0"
  : !process.env.NO_COLOR && !!process.stdout.isTTY;

const style = (open: number, close: number) => (text: string) =>
  useColor ? `\x1b[${open}m${text}\x1b[${close}m` : text;

export const bold = style(1, 22);
export const dim = style(2, 22);
export const red = style(31, 39);
export const green = style(32, 39);
export const yellow = style(33, 39);
export const cyan = style(36, 39);

/** Width of the line that right-aligned details end at. */
const WIDTH = Math.min(process.stdout.columns || 80, 80);

/** The visible length of a string, ignoring color codes. */
export function visible(text: string): number {
  return text.replace(/\x1b\[\d+m/g, "").length;
}

/** text on the left, detail right-aligned; detail moves to the next line if there's no room. */
export function columns(text: string, detail = ""): string {
  if (!detail) return text;
  const gap = WIDTH - visible(text) - visible(detail);
  return gap >= 2 ? text + " ".repeat(gap) + detail : `${text}\n${" ".repeat(Math.max(WIDTH - visible(detail), 2))}${detail}`;
}

/** Shortens text to fit the line, keeping the start. */
function fit(text: string, room: number): string {
  return text.length <= room ? text : `${text.slice(0, Math.max(room - 1, 1))}…`;
}

/** The command's first line, e.g. "werkstatt run 002 · Create a timesheet entry". */
export function title(command: string, subject = "") {
  console.log(`\n${bold(command)}${subject ? dim(` · ${subject}`) : ""}`);
}

/** Starts a phase: a headed block, with the agent that works in it on the right. */
export function phase(name: string, agent = "") {
  console.log(`\n${columns(`${cyan("●")} ${bold(name)}`, dim(agent))}`);
}

/** One step of the agent inside a phase. */
export function step(text: string) {
  const first = text.trim().split("\n")[0];
  if (first) console.log(`  ${dim("│")} ${dim(fit(first, WIDTH - 4))}`);
}

/** A tool call of the agent inside a phase; a long command or path keeps its end, where the file name is. */
export function tool(name: string, summary: string) {
  const room = WIDTH - 4 - `→ ${name} `.length;
  const shown = summary.length <= room ? summary : `…${summary.slice(-(room - 1))}`;
  console.log(`  ${dim("│")} ${dim(`→ ${name} ${shown}`.trimEnd())}`);
}

/** Something werkstatt itself did or noticed within a phase, e.g. a guard decision. */
export function warn(text: string) {
  console.log(`  ${yellow("!")} ${yellow(fit(text.split("\n")[0], WIDTH - 4))}`);
}

/** A line of information outside of agent work. */
export function note(text: string) {
  console.log(`  ${dim("·")} ${text}`);
}

/** The outcome of a phase or of the whole command. */
export function done(text: string, detail = "", indent = true) {
  console.log(columns(`${indent ? "  " : ""}${green("✔")} ${text}`, dim(detail)));
}

export function failed(text: string, detail = "", indent = true) {
  console.log(columns(`${indent ? "  " : ""}${red("✘")} ${text}`, dim(detail)));
}

export function skipped(text: string, detail = "", indent = true) {
  console.log(columns(`${indent ? "  " : ""}${dim("–")} ${dim(text)}`, dim(detail)));
}

/** Labelled lines under a result, e.g. "Review  <path>". */
export function facts(rows: [string, string][]) {
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) {
    const [first, ...rest] = value.split("\n");
    console.log(`  ${dim(label.padEnd(width))}  ${first}`);
    for (const line of rest) console.log(`  ${" ".repeat(width)}  ${line}`);
  }
}

/** A block of text, indented – e.g. why a run stopped. */
export function block(text: string) {
  for (const line of text.trimEnd().split("\n")) console.log(`  ${line}`);
}

/** "$1.51 · 26 turns" */
export function cost(usd: number, turns?: number): string {
  return `$${usd.toFixed(2)}${turns === undefined ? "" : ` · ${turns} turns`}`;
}

/** "8m 12s" */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** The prompt sign before user input. */
export const ask = (text: string) => `${cyan("›")} ${text}`;
