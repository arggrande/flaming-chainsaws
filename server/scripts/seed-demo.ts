// Fills a board with made-up cards, sessions and pull requests, for screenshots and for trying
// the board without real data. It only runs when SESSION_BOARD_HOME is set, so it can never
// write to the board in your home folder, and it replaces whatever database is there.
//
// Start the server afterwards with the same SESSION_BOARD_HOME, with CLAUDE_CONFIG_DIR pointing
// at an empty folder (so your real sessions are not read in) and without the Jira variables.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StatusCategory } from '../src/columns.ts';
import { dataDir, defaultConfigPath } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import type { PrState } from '../src/prStatus.ts';
import { Store } from '../src/repos.ts';

if (!process.env.SESSION_BOARD_HOME) {
  console.error('Set SESSION_BOARD_HOME to a scratch folder first. This script replaces the database it finds there.');
  process.exit(1);
}

const home = dataDir();
mkdirSync(home, { recursive: true });
for (const file of ['board.db', 'board.db-wal', 'board.db-shm']) rmSync(join(home, file), { force: true });
writeFileSync(defaultConfigPath(), `${JSON.stringify({ port: Number(process.env.DEMO_PORT ?? 4319), projects: ['ABC', 'XYZ'] }, null, 2)}\n`);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const store = new Store(openDb(join(home, 'board.db')));

let sessionNumber = 0;
/** Adds a session and returns its id. `age` is how long ago it was last touched. */
function session(title: string, age: number, folder = 'widgets', branch: string | null = null): string {
  sessionNumber++;
  const sessionId = `00000000-0000-4000-8000-${String(sessionNumber).padStart(12, '0')}`;
  store.upsertSessions([
    { sessionId, title, firstPrompt: title, cwd: `C:\\dev\\${folder}`, gitBranch: branch, lastModified: now - age, createdAt: now - age - HOUR },
  ]);
  return sessionId;
}

/** Records pull requests on a session, with a state that is not checked against GitHub. */
function pulls(sessionId: string, repository: string, prs: [number, PrState][]): void {
  const links = prs.map(([number], i) => ({ url: `https://github.com/example/${repository}/pull/${number}`, number, repository: `example/${repository}`, linkedAt: now - DAY + i }));
  store.replacePrs(sessionId, links, now);
  // A check time far in the future keeps the server from asking GitHub about these made-up pull requests.
  prs.forEach(([, state], i) => store.setPrStatus(links[i]!.url, state, now + 3650 * DAY));
}

interface Ticket {
  key: string;
  type: string;
  status: string;
  category: StatusCategory;
  summary: string;
  changedDaysAgo?: number;
}

/** Adds a card that follows a made-up Jira ticket and returns the card's id. */
function ticket({ key, type, status, category, summary, changedDaysAgo = 1 }: Ticket): number {
  store.upsertIssues([
    {
      key,
      project: key.replace(/-\d+$/, ''),
      summary,
      status,
      statusCategory: category,
      issueType: type,
      sprint: 'Sprint 42',
      assignee: 'Sam Example',
      statusChangedAt: now - changedDaysAgo * DAY,
      fetchedAt: now,
    },
  ]);
  return store.createCard({ title: summary, jiraKey: key, now }).id;
}

const link = (cardId: number, sessionIds: string[], source: 'auto' | 'manual' = 'manual') => sessionIds.forEach((id) => store.setLink(id, cardId, source));

// ---- Todo ----
const sso = ticket({ key: 'ABC-212', type: 'Story', status: 'To Do', category: 'new', summary: 'Add single sign-on to the admin page' });
const ssoSessions = [
  session('ABC-212 Plan the sign-in flow', 20 * MINUTE, 'widgets', 'abc-212-sso'),
  session('Review the token validation', 50 * MINUTE, 'widgets', 'abc-212-sso'),
  session('Fix the redirect loop on sign-out', 2 * HOUR, 'widgets\\.claude\\worktrees\\abc-212-redirect', 'abc-212-redirect'),
  session('Write the sign-in tests', 5 * HOUR, 'widgets', 'abc-212-sso'),
  session('Why does the callback 404 in staging?', 9 * HOUR, 'widgets'),
  session('Sketch the settings screen', DAY, 'widgets-web', 'abc-212-settings'),
  session('Compare identity providers', 2 * DAY, 'widgets'),
  session('Read the existing session middleware', 3 * DAY, 'widgets'),
];
link(sso, ssoSessions);
pulls(ssoSessions[0]!, 'widgets', [[218, 'merged'], [220, 'merged'], [231, 'open']]);
pulls(ssoSessions[2]!, 'widgets', [[233, 'draft']]);
pulls(ssoSessions[5]!, 'widgets-web', [[57, 'open']]);
ticket({ key: 'ABC-240', type: 'Task', status: 'To Do', category: 'new', summary: 'Rate-limit the public search endpoint' });
ticket({ key: 'XYZ-31', type: 'Task', status: 'To Do', category: 'new', summary: 'Rotate the staging signing keys and bring them into the infrastructure templates' });

// ---- In Progress ----
const exportBug = ticket({ key: 'ABC-198', type: 'Bug', status: 'In Progress', category: 'indeterminate', summary: 'Export leaves the address column blank when the sheet is opened before it finishes loading' });
const exportSessions = [session('ABC-198 Reproduce the blank column', 3 * HOUR, 'widgets', 'abc-198-export'), session('Trace the export job', 6 * DAY, 'widgets', 'abc-198-export')];
link(exportBug, exportSessions, 'auto');
pulls(exportSessions[0]!, 'widgets', [[244, 'open']]);

const email = ticket({ key: 'ABC-225', type: 'Task', status: 'In Progress', category: 'indeterminate', summary: 'Cap concurrent email sends per account' });
const emailSessions = [
  session('ABC-225 Add the send limiter', 40 * MINUTE, 'mailer', 'abc-225-limiter'),
  session('Load-test the limiter', 4 * HOUR, 'mailer', 'abc-225-limiter'),
  session('Why are sends queued twice?', DAY, 'mailer'),
  session('Read the provider rate-limit docs', 2 * DAY, 'mailer'),
];
link(email, emailSessions);
pulls(emailSessions[0]!, 'mailer', [[236, 'merged'], [239, 'closed']]);

const upload = ticket({ key: 'XYZ-27', type: 'Bug', status: 'In Progress', category: 'indeterminate', summary: 'Uploads over 2 GB fail with a timeout' });
const uploadSessions = [session('XYZ-27 Chunk large uploads', 7 * HOUR, 'storage', 'xyz-27-chunked')];
link(upload, uploadSessions, 'auto');
pulls(uploadSessions[0]!, 'storage', [[12, 'draft']]);
ticket({ key: 'ABC-233', type: 'Task', status: 'In Progress', category: 'indeterminate', summary: 'Provision a build runner for the mobile app' });

// ---- In Review ----
const probe = store.createCard({ title: 'Log probe for the nightly import', manualColumnId: 'in-review', now }).id;
const probeSessions = [session('Add a log probe to the nightly import', 7 * HOUR, 'importer', 'log-probe')];
link(probe, probeSessions);
pulls(probeSessions[0]!, 'importer', [[8, 'merged'], [9, 'open']]);

const review = ticket({ key: 'XYZ-19', type: 'Subtask', status: 'In Review', category: 'indeterminate', summary: 'Follow up the login review: one owner for the rule, and logs that show who was refused' });
const reviewSessions = [session('XYZ-19 Address the review findings', 35 * MINUTE, 'widgets', 'xyz-19-review')];
link(review, reviewSessions, 'auto');
pulls(reviewSessions[0]!, 'widgets', [[241, 'open']]);
ticket({ key: 'ABC-176', type: 'Story', status: 'In Review', category: 'indeterminate', summary: 'Move PDF generation to the new renderer' });

// ---- Done ----
const invite = ticket({ key: 'ABC-150', type: 'Bug', status: 'Done', category: 'done', summary: 'Invite links work only on the portal they were made on' });
const inviteSessions = [session('ABC-150 Fix invite links across portals', DAY, 'widgets', 'abc-150-invites')];
link(invite, inviteSessions, 'auto');
pulls(inviteSessions[0]!, 'widgets', [[201, 'merged']]);
ticket({ key: 'ABC-162', type: 'Task', status: 'Done', category: 'done', summary: 'Bump the JSON library for the security advisory', changedDaysAgo: 3 });

const container = ticket({ key: 'XYZ-12', type: 'Story', status: 'Done', category: 'done', summary: 'Upgrade the dependency injection container', changedDaysAgo: 5 });
const containerSessions = Array.from({ length: 9 }, (_, i) => session(`XYZ-12 Upgrade step ${i + 1}`, (5 + i) * DAY, 'widgets', 'xyz-12-container'));
link(container, containerSessions, 'auto');
pulls(containerSessions[0]!, 'widgets', [[181, 'merged'], [184, 'merged'], [187, 'merged'], [190, 'merged'], [193, 'merged']]);

// ---- Inbox: recent sessions with no card ----
session('Why is the nightly import slow?', 4 * MINUTE, 'importer');
session('ABC-251: tidy the retry helper', 45 * MINUTE, 'widgets', 'abc-251-retry');
session('Draft the release notes', 3 * HOUR, 'widgets');
session('Explain the storage layout to a new starter', DAY, 'storage');
session('Try the new test runner', DAY + 2 * HOUR, 'widgets-web', 'try-test-runner');
session('Running HTTP and HTTPS side by side on the metrics store', 2 * DAY, 'metrics');

store.db.close();
console.log(`Demo board written to ${home}: ${sessionNumber} sessions.`);
