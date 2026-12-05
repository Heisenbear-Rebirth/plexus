// Opening a session of the Dynamic Island in its own app. The Plexus service
// sends a plan (src/client-opener.mjs); the desktop app runs it only if every
// step passes the rules here: a known app started with at most one path that
// exists, or a link to a session of a known extension.
import { isAbsolute } from 'node:path';

export const LAUNCH = new Set(['vscode', 'cursor', 'antigravity']);
const LINKS = [
  /^vscode:\/\/anthropic\.claude-code\/open\?session=[A-Za-z0-9_-]{1,128}$/,
  /^vscode:\/\/openai\.chatgpt\/local\/[A-Za-z0-9_-]{1,128}$/,
];

// The plan's steps, cleaned, or null if any step breaks the rules.
export function checkPlan(plan, { exists }) {
  const steps = plan?.steps;
  if (!Array.isArray(steps) || !steps.length || steps.length > 3) return null;
  const clean = [];
  for (const step of steps) {
    if (step && typeof step.launch === 'string') {
      const args = Array.isArray(step.args) ? step.args : [];
      if (!LAUNCH.has(step.launch) || args.length > 1) return null;
      if (args.some(arg => typeof arg !== 'string' || !isAbsolute(arg) || arg.startsWith('-') || !exists(arg))) return null;
      clean.push({ launch: step.launch, args: [...args], foreground: step.foreground === true });
    } else if (step && typeof step.url === 'string') {
      if (!LINKS.some(link => link.test(step.url))) return null;
      clean.push({ url: step.url, afterForeground: step.afterForeground === true });
    } else return null;
  }
  return clean;
}

// Runs the steps. `front` says whether the island holds the front (so the
// apps it starts may take it over) and waits until another app has taken
// it. A link that must reach the window in front is left out when that
// window never came up. Returns whether anything was opened.
export async function runPlan(steps, { launch, openUrl, front, waitMs = 4000 }) {
  let opened = false, inFront = false;
  for (const step of steps) {
    if (step.launch) {
      if (!await launch(step.launch, step.args)) break;
      opened = true;
      if (step.foreground) inFront = front.held && await front.wait(waitMs);
    } else {
      if (step.afterForeground && !inFront) break;
      await openUrl(step.url); opened = true;
    }
  }
  return opened;
}
