import { listSessions } from '@anthropic-ai/claude-agent-sdk';
import type { SessionInput } from './repos.ts';

/** Where the board learns which Claude Code sessions exist. */
export interface SessionSource {
  list(): Promise<SessionInput[]>;
}

/** Reads sessions across every project through the Agent SDK. The board never parses transcripts itself. */
export class SdkSessionSource implements SessionSource {
  private readonly includeProgrammatic: boolean;
  constructor(options: { includeProgrammatic?: boolean } = {}) {
    this.includeProgrammatic = options.includeProgrammatic ?? true;
  }

  async list(): Promise<SessionInput[]> {
    const sessions = await listSessions({ includeProgrammatic: this.includeProgrammatic });
    return sessions.map((s) => ({
      sessionId: s.sessionId,
      title: s.customTitle ?? s.summary ?? null,
      firstPrompt: s.firstPrompt ?? null,
      gitBranch: s.gitBranch ?? null,
      cwd: s.cwd ?? null,
      lastModified: s.lastModified,
      createdAt: s.createdAt ?? null,
    }));
  }
}
