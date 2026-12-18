import type { Page } from '@playwright/test';
import type {
  AuthType,
  DisplayPreferences,
  PersistedConnection,
  PersistedDoc,
} from '../../src/app/core/persistence/local-storage';
import type { RailState, TabDoc } from '../../src/app/core/persistence/tab-store';
import type { FakeAgentServer } from '../fake-agent/server';
import type { Profile } from '../fake-agent/wire';

/**
 * Writes the app's persisted documents before it boots (see the README of this
 * directory for why specs seed): the shared one into `localStorage`, the tab
 * one into `sessionStorage`. The seeds apply on the first load of a context
 * and of a tab respectively, so reloads keep what the app wrote — and a spec
 * may open further pages in the same context, which boot seeded too.
 */

const STORAGE_KEY = 'agent-mission-control:v1';
const SEED_MARKER = 'amc-e2e-seeded';
const TAB_KEY = 'agent-mission-control:tab:v1';
const TAB_SEED_MARKER = 'amc-e2e-tab-seeded';

/** Mirrors `defaultPreferences()`; the type import keeps it honest. */
const DEFAULT_PREFS: DisplayPreferences = {
  theme: 'system',
  density: 'comfortable',
  collapseThinking: true,
  collapseToolCalls: true,
  enterToSend: true,
  deleteEmptySessions: 'always',
  notifications: false,
  diffView: 'unified',
  autoConnect: true,
};

export interface SeedInput {
  profile: Profile;
  name?: string;
  enabled?: boolean;
  /** Start with the rail connection row expanded. */
  expanded?: boolean;
  /** Override the URL (e.g. a dead endpoint for failure scenarios). */
  url?: string;
  /** The acp-demux backend type with seeded credentials (Standard otherwise). */
  backend?: 'acp-demux';
  /** The acp-demux authentication type (basic when a key is given, none otherwise). */
  auth?: AuthType;
  /** HTTP Basic username for the acp-demux ticket request. */
  username?: string;
  /** The acp-demux key; seeded keys are remembered ones (they go in the shared document). */
  key?: string;
  /** The token endpoint's URL (auth token-endpoint). */
  tokenUrl?: string;
  /** The JSON path of the minted token in the endpoint's answer. */
  tokenPath?: string;
  /** The JSON path of the token's lifetime in seconds. */
  expiresInPath?: string;
  /** Minutes to hold a token that states no lifetime. */
  fallbackMinutes?: number;
}

export async function seed(
  page: Page,
  agent: FakeAgentServer,
  input: {
    connections?: SeedInput[];
    prefs?: Partial<DisplayPreferences>;
  } = {},
): Promise<PersistedConnection[]> {
  const inputs = input.connections ?? [{ profile: 'v2' }];
  const connections: PersistedConnection[] = inputs.map((c, i) => ({
    id: `c-e2e-${i + 1}`,
    name: c.name ?? `fake-${c.profile}`,
    url: c.url ?? agent.url(c.profile),
    enabled: c.enabled ?? true,
    order: i,
    backend: c.backend ?? 'standard',
    auth: c.auth ?? (c.key ? 'basic' : 'none'),
    username: c.username ?? '',
    key: c.key ?? '',
    tokenUrl: c.tokenUrl ?? '',
    tokenPath: c.tokenPath ?? '',
    expiresInPath: c.expiresInPath ?? '',
    fallbackMinutes: c.fallbackMinutes ?? 0,
  }));
  const rail: RailState = { connections: {}, projects: {} };
  inputs.forEach((c, i) => {
    if (c.expanded) rail.connections[`c-e2e-${i + 1}`] = true;
  });
  const doc: PersistedDoc = {
    version: 8,
    connections,
    prefs: { ...DEFAULT_PREFS, ...(input.prefs ?? {}) },
    subagents: {},
    usage: {},
    recentModels: {},
    drafts: {},
  };
  const tab: TabDoc = {
    version: 1,
    rail,
    railVisible: true,
    railWidth: 360,
    expansions: {},
  };
  // Context level, not page: every page the context creates runs this, so
  // each tab boots seeded. The markers are per storage: the shared document
  // once per context, the tab document once per tab (a fresh tab has an empty
  // `sessionStorage`, while a reload must keep what the app wrote).
  await page.context().addInitScript(
    (payload: {
      key: string;
      marker: string;
      raw: string;
      tabKey: string;
      tabMarker: string;
      tabRaw: string;
    }) => {
      try {
        if (!localStorage.getItem(payload.marker)) {
          localStorage.setItem(payload.key, payload.raw);
          localStorage.setItem(payload.marker, '1');
        }
        if (!sessionStorage.getItem(payload.tabMarker)) {
          sessionStorage.setItem(payload.tabKey, payload.tabRaw);
          sessionStorage.setItem(payload.tabMarker, '1');
        }
      } catch {
        // A closed or quirky storage: the app falls back to its own defaults.
      }
    },
    {
      key: STORAGE_KEY,
      marker: SEED_MARKER,
      raw: JSON.stringify(doc),
      tabKey: TAB_KEY,
      tabMarker: TAB_SEED_MARKER,
      tabRaw: JSON.stringify(tab),
    },
  );
  return connections;
}
