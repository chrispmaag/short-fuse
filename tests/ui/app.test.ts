// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESETS, type SetupConfig } from '../../src/engine/types';
import { createApp, shareLink, type AppConfig, type SessionApi } from '../../src/ui/app';
import { FakeSession, click, flush, makeBobView, makeOverView, makeView, q, seat, typeInto } from './fixtures';

let root: HTMLElement;
const STANDARD = PRESETS.find((p) => p.id === 'standard')!.setup;
const TRAINING = PRESETS.find((p) => p.id === 'training')!.setup;

function makeApi() {
  const sessions: FakeSession[] = [];
  const api = {
    startVsAI: vi.fn((opts: { setup: SetupConfig; name?: string }) => {
      const s = new FakeSession(makeView(), { host: true, setup: opts.setup, seats: [seat(0, opts.name || 'You'), seat(1, 'AI teammate', { isAI: true, isHost: false })] });
      sessions.push(s);
      return s;
    }),
    hostOnline: vi.fn(async (opts: { name: string; setup: SetupConfig }) => {
      const s = new FakeSession(null, { me: 0, status: 'waiting', host: true, setup: opts.setup, seats: [seat(0, opts.name || 'Player 1')] });
      sessions.push(s);
      return { code: 'H0STX', session: s };
    }),
    joinOnline: vi.fn(async (opts: { name: string }) => {
      const s = new FakeSession(null, { me: 1, status: 'waiting', seats: [seat(0, 'Ada'), seat(1, opts.name)] });
      sessions.push(s);
      return s;
    }),
  };
  return { api: api as unknown as SessionApi & typeof api, sessions };
}

const baseConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  kind: 'broadcast',
  shareBase: 'http://localhost:5197/',
  storage: null,
  ...over,
});

beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});

describe('shareLink', () => {
  it('adds &net=broadcast only for broadcast', () => {
    expect(shareLink('https://x.io/sf/', 'AB', 'peer')).toBe('https://x.io/sf/?join=AB');
    expect(shareLink('https://x.io/sf/', 'AB', 'broadcast')).toBe('https://x.io/sf/?join=AB&net=broadcast');
  });
});

describe('app flows', () => {
  it('vs AI: calls startVsAI with setup, seed and name, then shows the table', () => {
    const { api, sessions } = makeApi();
    const app = createApp(root, api, baseConfig({ seed: 42 }));
    app.showLobby();
    typeInto(root, 'name-input', 'Ada');
    click(root, 'preset-training');
    click(root, 'play-ai');
    expect(api.startVsAI).toHaveBeenCalledWith({ setup: TRAINING, players: 2, seed: 42, name: 'Ada' });
    expect(api.hostOnline).not.toHaveBeenCalled();
    expect(q(root, 'table')).not.toBeNull();
    expect(app.session).toBe(sessions[0]);
    expect(app.latestView()?.turn).toBe(3);

    sessions[0].emit(makeOverView());
    click(root, 'play-again');
    expect(sessions[0].start).toHaveBeenCalledOnce();
    expect(api.startVsAI).toHaveBeenCalledTimes(1);
  });

  it('back to lobby disposes the session', () => {
    const { api, sessions } = makeApi();
    const app = createApp(root, api, baseConfig());
    app.showLobby();
    click(root, 'play-ai');
    sessions[0].emit(makeOverView());
    click(root, 'back-to-lobby');
    expect(sessions[0].disposed).toBe(true);
    expect(q(root, 'lobby')).not.toBeNull();
    expect(app.session).toBeNull();
  });

  it('host online → waiting room → start → table', async () => {
    const { api, sessions } = makeApi();
    createApp(root, api, baseConfig({ seed: 7 })).showLobby();
    typeInto(root, 'name-input', 'Ada');
    click(root, 'host-online');
    await flush();
    expect(api.hostOnline).toHaveBeenCalledWith({ name: 'Ada', setup: STANDARD, players: 2, seed: 7, kind: 'broadcast' });
    const s = sessions[0];
    expect(q(root, 'waiting-room')).not.toBeNull();
    expect(q(root, 'share-link')!.textContent).toBe('http://localhost:5197/?join=H0STX&net=broadcast');
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(true);

    s.seats([seat(0, 'Ada'), seat(1, 'Bob')]);
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(false);
    s.startResult = { ok: false, error: 'Not ready.' };
    click(root, 'start-btn');
    expect(q(root, 'start-error')!.textContent).toBe('Not ready.');

    s.startResult = { ok: true };
    click(root, 'start-btn');
    expect(s.start).toHaveBeenCalledTimes(2);
    s.status('connected');
    expect(q(root, 'table')).toBeNull(); // no view yet
    s.emit(makeView());
    expect(q(root, 'table')).not.toBeNull();
    expect(q(root, 'chat-input')).not.toBeNull();
  });

  it('join → guest waiting room → table when the host starts', async () => {
    const { api, sessions } = makeApi();
    createApp(root, api, baseConfig({ kind: 'peer', joinCode: 'J01NX' })).showLobby();
    expect((q(root, 'join-code-input') as HTMLInputElement).value).toBe('J01NX');
    typeInto(root, 'name-input', 'Bob');
    click(root, 'join-btn');
    await flush();
    expect(api.joinOnline).toHaveBeenCalledWith({ code: 'J01NX', name: 'Bob', kind: 'peer' });
    expect(q(root, 'start-btn')).toBeNull();
    expect(q(root, 'waiting-host')!.textContent).toContain('Waiting for Ada to start');
    expect(q(root, 'share-link')!.textContent).toBe('http://localhost:5197/?join=J01NX');

    const s = sessions[0];
    s.emit(makeBobView({ current: 0 }));
    expect(q(root, 'table')).toBeNull(); // still waiting
    s.status('connected');
    expect(q(root, 'table')!.getAttribute('data-my-turn')).toBe('false');
    expect(q(root, 'turn-indicator')!.textContent).toBe("Ada's turn…");
  });

  it('leave from the waiting room disposes the session', async () => {
    const { api, sessions } = makeApi();
    createApp(root, api, baseConfig()).showLobby();
    click(root, 'host-online');
    await flush();
    click(root, 'leave-table');
    expect(sessions[0].disposed).toBe(true);
    expect(q(root, 'lobby')).not.toBeNull();
  });

  it('join failure shows an error in the lobby', async () => {
    const { api } = makeApi();
    api.joinOnline.mockImplementationOnce(async () => {
      throw new Error('table is full');
    });
    createApp(root, api, baseConfig()).showLobby();
    typeInto(root, 'join-code-input', 'NOPEX');
    click(root, 'join-btn');
    await flush();
    await flush();
    expect(q(root, 'lobby-error')!.textContent).toContain('table is full');
    expect((q(root, 'join-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  it('player count reaches the factories and is remembered', async () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const { api } = makeApi();
    const app = createApp(root, api, baseConfig({ storage }));
    app.showLobby();
    click(root, 'players-4');
    click(root, 'play-ai');
    expect(api.startVsAI.mock.calls[0][0]).toMatchObject({ players: 4 });
    app.showLobby();
    expect(q(root, 'players-4')!.getAttribute('aria-checked')).toBe('true');
    click(root, 'players-5');
    click(root, 'host-online');
    await flush();
    expect(api.hostOnline.mock.calls[0][0]).toMatchObject({ players: 5 });
  });

  it('waiting room: host resizes the table and adds AI through the session', async () => {
    const { api } = makeApi();
    const s = new FakeSession(null, { me: 0, status: 'waiting', host: true, size: 3, seats: [seat(0, 'Ada')] });
    api.hostOnline.mockImplementationOnce(async () => ({ code: 'H0STX', session: s }));
    createApp(root, api, baseConfig()).showLobby();
    click(root, 'host-online');
    await flush();
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 1/3');
    click(root, 'table-size-4');
    expect(s.setTableSize).toHaveBeenCalledWith(4);
    s.resize(4);
    expect(q(root, 'seat-count')!.textContent).toBe('Seats 1/4');
    click(root, 'seat-ai-2');
    expect(s.setSeatAI).toHaveBeenCalledWith(2, true);
    s.tableResult = { ok: false, error: 'Seat 2 is taken.' };
    click(root, 'seat-ai-3');
    expect(q(root, 'start-error')!.textContent).toBe('Seat 2 is taken.');
    s.seats([seat(0, 'Ada'), seat(1, 'Bob'), seat(2, 'AI 2', { isAI: true, isHost: false }), seat(3, 'AI 3', { isAI: true, isHost: false })]);
    expect((q(root, 'start-btn') as HTMLButtonElement).disabled).toBe(false);
    click(root, 'seat-ai-3');
    expect(s.setSeatAI).toHaveBeenLastCalledWith(3, false);
  });

  it('remembers name and preset in storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const { api } = makeApi();
    const app = createApp(root, api, baseConfig({ storage }));
    app.showLobby();
    typeInto(root, 'name-input', 'Mira');
    click(root, 'preset-tricky');
    click(root, 'play-ai');
    app.showLobby();
    expect((q(root, 'name-input') as HTMLInputElement).value).toBe('Mira');
    expect(q(root, 'preset-tricky')!.getAttribute('aria-checked')).toBe('true');
  });
});
