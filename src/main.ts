import './styles.css';
import type { GameSession, GameState, PlayerView, TransportKind } from './engine/types';
import { hostOnline, joinOnline, startVsAI } from './net/session';
import { createApp, type SessionApi } from './ui/app';
import { normalizeJoinCode } from './ui/lobby';

declare global {
  interface Window {
    __sf?: {
      readonly session: GameSession | null;
      view(): PlayerView | null;
      state(): GameState | null;
    };
  }
}

const params = new URLSearchParams(location.search);
const seedRaw = params.get('seed');
const seed = seedRaw !== null && /^-?\d+$/.test(seedRaw.trim()) ? Number(seedRaw) : undefined;
const kind: TransportKind = params.get('net') === 'broadcast' ? 'broadcast' : 'peer';
const joinRaw = params.get('join');
const joinCode = joinRaw ? normalizeJoinCode(joinRaw) || null : null;

let storage: Storage | null = null;
try {
  storage = window.localStorage;
} catch {
  storage = null;
}

const root = document.getElementById('app') ?? document.body;
const api: SessionApi = { startVsAI, hostOnline, joinOnline };

const app = createApp(root, api, {
  seed,
  kind,
  joinCode,
  shareBase: location.origin + location.pathname,
  storage,
});
app.showLobby();

if (params.get('debug') === '1') {
  window.__sf = {
    get session() {
      return app.session;
    },
    view: () => app.latestView(),
    state: () => app.session?.debugState?.() ?? null,
  };
}
