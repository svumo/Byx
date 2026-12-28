// The words of one step of a job (pure, unit-tested in node).
import { kindOf, isScript, mcpOf, nameOf, nowText, line } from "./activityRows.js";

const inputOf = (s) => (s && s.input && typeof s.input === "object" ? s.input : {});

/** The short label: what the call was, with the file, command or words it was about. */
export function shortLabel(s) {
  const about = line(inputOf(s).description);
  if (isScript(s)) return about || "Ran a script";
  if (s.name === "AskUserQuestion" || s.name === "ask_user") return "Asked you a question";
  if (s.name === "ExitPlanMode") return "Proposed a plan";
  const kind = kindOf(s), name = () => nameOf(s, kind);
  if (kind === "mcp") return mcpOf(s).server + ": " + name();
  if (kind === "run") return about || "Ran " + name();
  if (kind === "read") return "Read " + name();
  if (kind === "edit") return "Edited " + name();
  if (kind === "find") return "Searched for " + name();
  if (kind === "web") return "Web: " + name();
  if (kind === "agent") return "Agent: " + name();
  return (s.name || "Tool") + (s.label ? " " + s.label : "");
}

/** A step's line: what runs now while it runs, else what it was. */
export const stepText = (item) => (item.state === "running" && nowText(item.step)) || shortLabel(item.step);
