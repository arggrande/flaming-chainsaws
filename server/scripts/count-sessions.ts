// One-off check: how many sessions the Agent SDK reports, and how their dates are spread.
import { listSessions } from '@anthropic-ai/claude-agent-sdk';

const started = Date.now();
const all = await listSessions();
const interactive = await listSessions({ includeProgrammatic: false });
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const histogram = (values: (number | undefined)[]) => {
  const counts = new Map<string, number>();
  for (const v of values) {
    const k = v === undefined ? 'none' : day(v);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort().slice(-20));
};

console.log(JSON.stringify({
  all: all.length,
  interactive: interactive.length,
  withBranch: all.filter((s) => s.gitBranch && s.gitBranch !== 'HEAD').length,
  createdLast14Days: all.filter((s) => s.createdAt && Date.now() - s.createdAt < 14 * 86_400_000).length,
  modifiedLast14Days: all.filter((s) => Date.now() - s.lastModified < 14 * 86_400_000).length,
  ms: Date.now() - started,
  lastModifiedByDay: histogram(all.map((s) => s.lastModified)),
  createdByDay: histogram(all.map((s) => s.createdAt)),
}, null, 2));
