import { MAX_PLAYERS, MIN_PLAYERS, PRESETS, SESSION_PLAYERS, type GameSession, type PlayerView, type SessionStatus, type SetupConfig, type TableSeat, type TransportKind } from '../engine/types';
import { captureFocus, clear, h, restoreFocus } from './dom';
import { isHostSession, mountGame, type GameController } from './game';
import { DEFAULT_CUSTOM, renderLobby, type LobbyController, type PresetChoice } from './lobby';
import { customSetupError } from './rules';
import { renderWaitingRoom } from './waiting';

/** The session factory functions from src/net/session.ts (injected for testability). */
export interface SessionApi {
  startVsAI(opts: { setup: SetupConfig; players?: number; seed?: number; name?: string; aiDelayMs?: number }): GameSession;
  hostOnline(opts: { name: string; setup: SetupConfig; players?: number; seed?: number; kind: TransportKind; code?: string }): Promise<{ code: string; session: GameSession }>;
  joinOnline(opts: { code: string; name: string; kind: TransportKind }): Promise<GameSession>;
}

export interface AppConfig {
  seed?: number;
  kind: TransportKind;
  joinCode?: string | null;
  /** location.origin + location.pathname */
  shareBase: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface App {
  readonly session: GameSession | null;
  latestView(): PlayerView | null;
  showLobby(): void;
}

const NAME_KEY = 'short-fuse-name';
const SETUP_KEY = 'short-fuse-setup';
const PLAYERS_KEY = 'short-fuse-players';

export function shareLink(base: string, code: string, kind: TransportKind): string {
  return `${base}?join=${encodeURIComponent(code)}${kind === 'broadcast' ? '&net=broadcast' : ''}`;
}

export function createApp(root: HTMLElement, api: SessionApi, config: AppConfig): App {
  let session: GameSession | null = null;
  let game: GameController | null = null;
  let lobby: LobbyController | null = null;
  let stopWatch: (() => void) | null = null;
  let joinCode = config.joinCode ?? null;
  let epoch = 0;

  const read = (key: string): string | null => {
    try {
      return config.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string) => {
    try {
      config.storage?.setItem(key, value);
    } catch {
      /* storage unavailable */
    }
  };

  let playerName = read(NAME_KEY) ?? '';
  const savedPlayers = Number(read(PLAYERS_KEY));
  let players = Number.isInteger(savedPlayers) && savedPlayers >= MIN_PLAYERS && savedPlayers <= MAX_PLAYERS ? savedPlayers : SESSION_PLAYERS;
  let preset: PresetChoice = 'standard';
  let custom: SetupConfig = DEFAULT_CUSTOM;
  try {
    const saved = JSON.parse(read(SETUP_KEY) ?? 'null') as { preset?: PresetChoice; custom?: SetupConfig } | null;
    if (saved?.preset && (saved.preset === 'custom' || PRESETS.some((p) => p.id === saved.preset))) preset = saved.preset;
    if (saved?.custom && customSetupError(saved.custom) === null) custom = { ...saved.custom, equipment: saved.custom.equipment ?? true };
  } catch {
    /* ignore bad storage */
  }

  function teardown() {
    epoch++;
    stopWatch?.();
    stopWatch = null;
    game?.dispose();
    game = null;
    session?.dispose();
    session = null;
  }

  function showLobby() {
    teardown();
    root.dataset.screen = 'lobby';
    lobby = renderLobby(
      root,
      { defaultName: playerName, joinCode, preset, custom, players },
      {
        playAI: (setup, name, n) => {
          saveName(name);
          savePlayers(n);
          startAI(setup, n);
        },
        hostTable: (setup, name, n) => {
          saveName(name);
          savePlayers(n);
          void host(setup, n);
        },
        playersChanged: (n) => savePlayers(n),
        joinTable: (code, name) => {
          saveName(name);
          void join(code);
        },
        setupChanged: (p, c) => {
          preset = p;
          custom = c;
          write(SETUP_KEY, JSON.stringify({ preset: p, custom: c }));
        },
      },
    );
    joinCode = null;
  }

  function savePlayers(n: number) {
    players = n;
    write(PLAYERS_KEY, String(n));
  }

  function saveName(name: string) {
    playerName = name;
    write(NAME_KEY, name);
  }

  /** Waiting room (online) until the session is 'connected' and a view has arrived, then the table. */
  function enterSession(s: GameSession, code: string | null) {
    session = s;
    lobby = null;
    let status: SessionStatus = 'waiting';
    let seats: TableSeat[] = [];
    let hasView = false;
    let error: string | null = null;
    let starting = false;
    let armed = false;
    let size = s.tableSize ?? SESSION_PLAYERS;
    /** Run a host-only table change and surface its error. */
    const change = (fn: (() => { ok: true } | { ok: false; error: string }) | undefined) => {
      if (!fn) return;
      error = null;
      try {
        const res = fn();
        if (!res.ok) error = res.error;
      } catch (err) {
        error = message(err);
      }
      update();
    };

    const update = () => {
      if (!armed || game || session !== s) return;
      if (status === 'connected' && hasView) {
        stopWatch?.();
        stopWatch = null;
        root.dataset.screen = 'table';
        game = mountGame(root, s, { backToLobby: () => showLobby() });
        return;
      }
      if (code === null) {
        root.dataset.screen = 'connecting';
        clear(root);
        root.appendChild(h('div', { class: 'panel center', role: 'status', testid: 'connecting', text: 'Arming the bomb…' }));
        return;
      }
      root.dataset.screen = 'waiting';
      const focus = captureFocus(root);
      let setup: SetupConfig | null = null;
      try {
        setup = s.setupConfig ?? null;
      } catch {
        setup = null;
      }
      renderWaitingRoom(
        root,
        {
          code,
          link: shareLink(config.shareBase, code, config.kind),
          seats,
          size,
          myId: s.me,
          isHost: isHostSession(s, seats, s.me),
          status,
          setup,
          error,
          starting,
        },
        {
          start: () => {
            if (!s.start) return;
            error = null;
            starting = true;
            update();
            let res;
            try {
              res = s.start();
            } catch (err) {
              res = { ok: false as const, error: message(err) };
            }
            starting = false;
            if (!res.ok) error = res.error;
            update();
          },
          leave: () => showLobby(),
          setSize: (n) => change(s.setTableSize && (() => s.setTableSize!(n))),
          setSeatAI: (id, ai) => change(s.setSeatAI && (() => s.setSeatAI!(id, ai))),
        },
      );
      restoreFocus(root, focus);
    };

    const unsubs = [
      s.onStatus((st) => {
        status = st;
        update();
      }),
      s.onSeats((list) => {
        seats = list;
        update();
      }),
      s.subscribe(() => {
        hasView = true;
        update();
      }),
    ];
    if (s.onTableSize) {
      unsubs.push(
        s.onTableSize((n) => {
          size = n;
          update();
        }),
      );
    }
    stopWatch = () => unsubs.forEach((u) => u());
    armed = true;
    update();
  }

  function startAI(setup: SetupConfig, n: number) {
    teardown();
    try {
      enterSession(api.startVsAI({ setup, players: n, seed: config.seed, name: playerName }), null);
    } catch (err) {
      showLobby();
      lobby?.setError(`Could not start the game: ${message(err)}`);
    }
  }

  async function host(setup: SetupConfig, n: number) {
    if (lobby) teardown();
    else showLobby();
    const my = epoch;
    lobby?.setBusy(true);
    lobby?.setStatus('Opening a table…');
    try {
      const res = await api.hostOnline({ name: playerName, setup, players: n, seed: config.seed, kind: config.kind });
      if (my !== epoch) {
        res.session.dispose();
        return;
      }
      enterSession(res.session, res.code);
    } catch (err) {
      if (my !== epoch) return;
      lobby?.setBusy(false);
      lobby?.setStatus('');
      lobby?.setError(`Could not open a table: ${message(err)}`);
    }
  }

  async function join(code: string) {
    if (lobby) teardown();
    else showLobby();
    const my = epoch;
    lobby?.setBusy(true);
    lobby?.setError('');
    lobby?.setStatus(`Joining table ${code}…`);
    try {
      const s = await api.joinOnline({ code, name: playerName, kind: config.kind });
      if (my !== epoch) {
        s.dispose();
        return;
      }
      enterSession(s, code);
    } catch (err) {
      if (my !== epoch) return;
      lobby?.setBusy(false);
      lobby?.setStatus('');
      lobby?.setError(`Could not join table ${code}: ${message(err)}`);
    }
  }

  return {
    get session() {
      return session;
    },
    latestView: () => game?.view() ?? null,
    showLobby,
  };
}

function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  return err == null ? 'unknown error' : String(err);
}
