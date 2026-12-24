import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { buildApp } from './api.ts';
import { ConfigError, dataDir, defaultConfigPath, loadConfig, type BoardConfig } from './config.ts';
import { openDb } from './db.ts';
import { runIndex } from './indexer.ts';
import { credentialsFromEnv, JiraClient } from './jira.ts';
import { jiraState, runJiraSync } from './jiraSync.ts';
import { scanPrLinks, TranscriptPrSource } from './prLinks.ts';
import { GhPrStatusSource, PrStatusUnavailable, refreshPrStatuses } from './prStatus.ts';
import { Store } from './repos.ts';
import { SdkSessionSource } from './sessionSource.ts';

const INDEX_EVERY_MS = 60_000;
const JIRA_EVERY_MS = 5 * 60_000;
const PR_STATUS_EVERY_MS = 60_000;

function readConfig(): BoardConfig {
  try {
    return loadConfig(defaultConfigPath());
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
}

/** Runs a task on a timer, never overlapping itself, and logs instead of crashing. */
function every(ms: number, name: string, task: () => Promise<void>): () => Promise<void> {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } catch (e) {
      console.error(`[${name}] ${(e as Error).message}`);
    } finally {
      running = false;
    }
  };
  setInterval(run, ms).unref();
  return run;
}

const cfg = readConfig();
const store = new Store(openDb(join(dataDir(), 'board.db')));
const source = new SdkSessionSource();
const prSource = new TranscriptPrSource();
const prStatusSource = new GhPrStatusSource();
let prStatusOff = false;
const credentials = credentialsFromEnv();
const jira = credentials ? new JiraClient({ baseUrl: cfg.jiraBaseUrl, credentials, sprintField: cfg.sprintField }) : null;

const index = every(INDEX_EVERY_MS, 'index', async () => {
  const result = await runIndex(store, source, cfg, Date.now());
  if (result.autoLinked > 0) console.log(`[index] linked ${result.autoLinked} session(s) to cards`);
});
// Reads only transcripts that changed since the last pass. The first pass reads them all, so it is not awaited at start.
const scanPrs = every(INDEX_EVERY_MS, 'prs', async () => {
  const read = await scanPrLinks(store, prSource, store.allSessions());
  if (read > 0) console.log(`[prs] read ${read} transcript(s) for pull requests`);
  void refreshPrs();
});
// Each pass reads only the pull requests on cards that are due a check; see prStatus.ts for how often that is.
const refreshPrs = every(PR_STATUS_EVERY_MS, 'pr status', async () => {
  if (prStatusOff) return;
  try {
    await refreshPrStatuses(store, prStatusSource, Date.now());
  } catch (e) {
    if (!(e instanceof PrStatusUnavailable)) throw e;
    prStatusOff = true;
    console.error(`[pr status] ${e.message}`);
  }
});
const syncJira = every(JIRA_EVERY_MS, 'jira', async () => {
  if (!jira) return;
  const state = await runJiraSync(store, jira, cfg, Date.now());
  if (state.state === 'error') console.error(`[jira] ${state.message}`);
});

const app = buildApp({
  store,
  cfg,
  now: () => Date.now(),
  jiraState: () => jiraState(store, jira !== null),
  refreshIssues: (keys) => {
    if (!jira) return;
    jira
      .byKeys(keys, Date.now())
      .then((issues) => store.upsertIssues(issues))
      .catch((e: Error) => console.error(`[jira] ${e.message}`));
  },
});

const webDist = resolve(import.meta.dirname, '../../web/dist');
if (existsSync(join(webDist, 'index.html'))) {
  await app.register(fastifyStatic, { root: webDist });
} else {
  app.get('/', async (_request, reply) =>
    reply.type('text/plain').send('The web app has not been built. Run "npm run build", or "npm run dev:web" for development.'),
  );
}

await index();
void scanPrs();
void syncJira();

const shutdown = async () => {
  await app.close();
  store.db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const address = await app.listen({ port: cfg.port, host: '127.0.0.1' });
console.log(`Flaming chainsaws: ${address}`);
console.log(`Sessions indexed: ${store.countSessions()}. Jira: ${jira ? 'configured' : 'not configured (set SESSION_BOARD_JIRA_EMAIL and SESSION_BOARD_JIRA_TOKEN)'}.`);
