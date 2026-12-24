import { describe, expect, it } from 'vitest';
import { defaultConfig, validateConfig, type BoardConfig } from '../src/config.ts';
import { placeIssue, placeManual } from '../src/columns.ts';

const cfg = (mutate?: (c: BoardConfig) => void): BoardConfig => {
  const c = structuredClone(defaultConfig);
  mutate?.(c);
  return validateConfig(c);
};

describe('placeIssue with the default configuration', () => {
  const c = cfg();
  it.each([
    ['To Do', 'new', 'todo'],
    ['In Progress', 'indeterminate', 'in-progress'],
    ['In Review', 'indeterminate', 'in-review'],
    ['Done', 'done', 'done'],
  ] as const)('%s goes to %s', (status, category, columnId) => {
    expect(placeIssue(c, { project: 'ABC', status, category })).toEqual({ kind: 'column', columnId, unmapped: false });
  });

  it('matches status names without regard to case', () => {
    expect(placeIssue(c, { project: 'XYZ', status: 'in review', category: 'indeterminate' })).toMatchObject({ columnId: 'in-review' });
  });

  it('archives Removed', () => {
    expect(placeIssue(c, { project: 'ABC', status: 'Removed', category: 'done' })).toEqual({ kind: 'archived' });
  });

  it.each([
    ['Backlog', 'new', 'todo'],
    ['Code Review', 'indeterminate', 'in-progress'],
    ['Released', 'done', 'done'],
  ] as const)('unmapped %s falls back by category to %s and is marked', (status, category, columnId) => {
    expect(placeIssue(c, { project: 'OTHER', status, category })).toEqual({ kind: 'column', columnId, unmapped: true });
  });
});

describe('placeIssue with other configurations', () => {
  it('prefers a project-scoped mapping over an unscoped one', () => {
    const c = cfg((x) => {
      x.statusMappings.push({ status: 'In Review', project: 'XYZ', column: 'in-progress' });
    });
    expect(placeIssue(c, { project: 'XYZ', status: 'In Review', category: 'indeterminate' })).toMatchObject({ columnId: 'in-progress' });
    expect(placeIssue(c, { project: 'ABC', status: 'In Review', category: 'indeterminate' })).toMatchObject({ columnId: 'in-review' });
  });

  it('works with three columns', () => {
    const c = cfg((x) => {
      x.columns = [
        { id: 'backlog', name: 'Backlog', role: 'todo' },
        { id: 'doing', name: 'Doing', role: 'active' },
        { id: 'shipped', name: 'Shipped', role: 'done' },
      ];
      x.statusMappings = [{ status: 'In Progress', column: 'doing' }];
    });
    expect(placeIssue(c, { project: 'ABC', status: 'In Progress', category: 'indeterminate' })).toEqual({ kind: 'column', columnId: 'doing', unmapped: false });
    expect(placeIssue(c, { project: 'ABC', status: 'In Review', category: 'indeterminate' })).toEqual({ kind: 'column', columnId: 'doing', unmapped: true });
    expect(placeIssue(c, { project: 'ABC', status: 'To Do', category: 'new' })).toEqual({ kind: 'column', columnId: 'backlog', unmapped: true });
  });

  it('falls back to the first active column when there are several', () => {
    const c = cfg((x) => {
      x.columns.splice(1, 0, { id: 'blocked', name: 'Blocked', role: 'active' });
    });
    expect(placeIssue(c, { project: 'X', status: 'Whatever', category: 'indeterminate' })).toEqual({ kind: 'column', columnId: 'blocked', unmapped: true });
  });
});

describe('placeManual', () => {
  const c = cfg();
  it('keeps a column that exists', () => {
    expect(placeManual(c, 'in-review')).toBe('in-review');
  });
  it('moves a card from a removed column to todo', () => {
    expect(placeManual(c, 'gone')).toBe('todo');
  });
  it('puts a card with no column in todo', () => {
    expect(placeManual(c, null)).toBe('todo');
  });
});
