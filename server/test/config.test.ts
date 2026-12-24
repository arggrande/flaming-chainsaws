import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, defaultConfig, loadConfig, validateConfig } from '../src/config.ts';

const clone = () => structuredClone(defaultConfig);

describe('validateConfig', () => {
  it('accepts the default configuration', () => {
    const cfg = validateConfig(clone());
    expect(cfg.columns.map((c) => c.name)).toEqual(['Todo', 'In Progress', 'In Review', 'Done']);
    expect(cfg.projects).toEqual([]);
    expect(cfg.archiveStatuses).toEqual(['Removed']);
  });

  it('accepts three columns', () => {
    const cfg = clone();
    cfg.columns = [
      { id: 'backlog', name: 'Backlog', role: 'todo' },
      { id: 'doing', name: 'Doing', role: 'active' },
      { id: 'shipped', name: 'Shipped', role: 'done' },
    ];
    cfg.statusMappings = [{ status: 'In Progress', column: 'doing' }];
    expect(validateConfig(cfg).columns).toHaveLength(3);
  });

  it('accepts several active columns', () => {
    const cfg = clone();
    cfg.columns.splice(2, 0, { id: 'blocked', name: 'Blocked', role: 'active' }, { id: 'qa', name: 'QA', role: 'active' });
    expect(validateConfig(cfg).columns).toHaveLength(6);
  });

  it('rejects duplicate column ids and names the id', () => {
    const cfg = clone();
    cfg.columns[1]!.id = 'todo';
    expect(() => validateConfig(cfg)).toThrow(ConfigError);
    expect(() => validateConfig(cfg)).toThrow(/duplicate column id "todo"/i);
  });

  it('rejects a mapping to an unknown column', () => {
    const cfg = clone();
    cfg.statusMappings.push({ status: 'QA', column: 'qa' });
    expect(() => validateConfig(cfg)).toThrow(/"QA".*unknown column "qa"/i);
  });

  it('rejects a missing todo role', () => {
    const cfg = clone();
    cfg.columns[0]!.role = 'active';
    expect(() => validateConfig(cfg)).toThrow(/exactly one column with role "todo".*found 0/i);
  });

  it('rejects two done roles', () => {
    const cfg = clone();
    cfg.columns[2]!.role = 'done';
    expect(() => validateConfig(cfg)).toThrow(/exactly one column with role "done".*found 2/i);
  });

  it('rejects an unknown role', () => {
    const cfg = clone() as unknown as { columns: { role: string }[] };
    cfg.columns[1]!.role = 'review';
    expect(() => validateConfig(cfg)).toThrow(/role must be one of/i);
  });

  it('reports every fault at once', () => {
    const cfg = clone();
    cfg.columns[1]!.id = 'todo';
    cfg.statusMappings.push({ status: 'QA', column: 'qa' });
    try {
      validateConfig(cfg);
      expect.unreachable();
    } catch (e) {
      expect((e as ConfigError).faults.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('uses the default card queries when a file written by an older version has none', () => {
    const cfg = clone() as Partial<typeof defaultConfig>;
    delete cfg.cardQueries;
    expect(validateConfig(cfg).cardQueries).toEqual(defaultConfig.cardQueries);
  });

  it('accepts an empty list of card queries and rejects a blank one', () => {
    expect(validateConfig({ ...clone(), cardQueries: [] }).cardQueries).toEqual([]);
    expect(() => validateConfig({ ...clone(), cardQueries: ['  '] })).toThrow(/cardQueries/);
  });

  it('rejects a non-object', () => {
    expect(() => validateConfig('nope')).toThrow(ConfigError);
  });
});

describe('loadConfig', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sb-config-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes the default on first run', () => {
    const path = join(dir, 'nested', 'board.config.json');
    const cfg = loadConfig(path);
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(cfg);
  });

  it('reads an existing file and fills defaults for omitted optional settings', () => {
    const path = join(dir, 'board.config.json');
    const cfg = clone() as Partial<typeof defaultConfig>;
    delete cfg.port;
    writeFileSync(path, JSON.stringify(cfg));
    expect(loadConfig(path).port).toBe(defaultConfig.port);
  });

  it('names the file when the JSON is malformed', () => {
    const path = join(dir, 'board.config.json');
    writeFileSync(path, '{ nope');
    expect(() => loadConfig(path)).toThrow(/board\.config\.json/);
  });
});
