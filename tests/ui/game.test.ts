// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingChoice } from '../../src/engine/types';
import { mountGame, type GameController } from '../../src/ui/game';
import { FakeSession, click, flush, makeBobView, makeOverView, makeSetupView, makeView, q, seat, typeInto } from './fixtures';

let root: HTMLElement;
let game: GameController | null = null;
const callbacks = { backToLobby: vi.fn() };

beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
  callbacks.backToLobby.mockReset();
});
afterEach(() => {
  game?.dispose();
  game = null;
});

const mount = (s: FakeSession) => (game = mountGame(root, s, callbacks));

describe('game flows', () => {
  it('shows a placeholder until the first view arrives', () => {
    const s = new FakeSession(null);
    mount(s);
    expect(q(root, 'connecting')).not.toBeNull();
    s.emit(makeView());
    expect(q(root, 'table')).not.toBeNull();
    expect(game!.view()?.turn).toBe(3);
  });

  it('setup: clicking my blue wire places the info token', async () => {
    const s = new FakeSession(makeSetupView());
    mount(s);
    click(root, 'wire-0-1-2');
    await flush();
    expect(s.intents).toEqual([{ type: 'setupInfo', wire: { stand: 1, slot: 2 } }]);
  });

  it('dual cut: target → value → confirm', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    expect(q(root, 'wire-1-0-2')!.getAttribute('aria-pressed')).toBe('true');
    click(root, 'cut-value-2');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 2 }], value: 2 }]);
    // Selection is cleared after acting.
    expect(q(root, 'value-picker')).toBeNull();
    expect(q(root, 'wire-1-0-2')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('dual cut: clicking another teammate wire replaces the single target', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    click(root, 'wire-1-1-0');
    expect(q(root, 'wire-1-0-2')!.getAttribute('aria-pressed')).toBe('false');
    click(root, 'cut-value-yellow');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 1, stand: 1, slot: 0 }], value: 'yellow' }]);
  });

  it('dual cut: clicking my own wire picks its value and passes `own`', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    click(root, 'wire-0-1-0'); // my 3 on stand B
    expect(q(root, 'cut-value-3')!.getAttribute('aria-pressed')).toBe('true');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 2 }], value: 3, own: { stand: 1, slot: 0 } }]);
  });

  it('picking a different value drops the own-wire choice', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    click(root, 'wire-0-1-0');
    click(root, 'cut-value-1');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 2 }], value: 1 }]);
  });

  it('dual scanner: toggle → two targets → value → confirm', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'scanner-toggle');
    expect(q(root, 'detector-scanner')!.getAttribute('aria-pressed')).toBe('true');
    click(root, 'wire-1-0-2');
    click(root, 'cut-value-2');
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(true);
    click(root, 'wire-1-0-3');
    expect((q(root, 'confirm-cut') as HTMLButtonElement).disabled).toBe(false);
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([
      {
        type: 'dualCut',
        targets: [
          { player: 1, stand: 0, slot: 2 },
          { player: 1, stand: 0, slot: 3 },
        ],
        value: 2,
        detector: 'scanner',
      },
    ]);
  });

  it('scanner: a third click replaces the oldest; toggling off keeps one target', () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'scanner-toggle');
    click(root, 'wire-1-0-1');
    click(root, 'wire-1-0-2');
    click(root, 'wire-1-0-3');
    expect(game!.ui.targets.map((t) => t.slot)).toEqual([2, 3]);
    click(root, 'scanner-toggle');
    expect(game!.ui.targets.map((t) => t.slot)).toEqual([2]);
  });

  it('cancel clears the selection', () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    click(root, 'cut-value-2');
    click(root, 'cancel-cut');
    expect(q(root, 'value-picker')).toBeNull();
    expect(game!.ui.targets).toEqual([]);
    expect(s.intents).toEqual([]);
  });

  it('solo cut and reveal reds emit their intents', async () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'action-solo-4');
    await flush();
    const reds = makeView({ turn: 5 });
    reds.seats[0].stands = [[{ cut: false, wire: { color: 'red', sort: 3.5 } }]];
    s.emit(reds);
    click(root, 'action-reveal-reds');
    await flush();
    expect(s.intents).toEqual([{ type: 'soloCut', value: 4 }, { type: 'revealReds' }]);
  });

  it('pending choice: the chooser answers through the modal', async () => {
    const pending: PendingChoice = { kind: 'scannerInfo', chooser: 1, actor: 0, value: 4, options: [{ player: 1, stand: 0, slot: 0 }, { player: 1, stand: 0, slot: 3 }] };
    const s = new FakeSession(makeBobView({ pending }));
    mount(s);
    click(root, 'choose-1');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 1 }]);
    // The actor's screen has no modal.
    const actor = new FakeSession(makeView({ pending }));
    game!.dispose();
    mount(actor);
    expect(q(root, 'choose-0')).toBeNull();
  });

  it('shows act() errors as a toast', async () => {
    const s = new FakeSession(makeView());
    s.nextResult = { ok: false, code: 'SOLO_NOT_ALLOWED', error: 'You cannot solo-cut 4 now.' };
    mount(s);
    click(root, 'action-solo-4');
    await flush();
    expect(q(root, 'toast')!.textContent).toContain('You cannot solo-cut 4 now.');
    click(root, 'toast-close');
    expect(q(root, 'toast')).toBeNull();
  });

  it('a new view that ends my turn drops the selection', () => {
    const s = new FakeSession(makeView());
    mount(s);
    click(root, 'wire-1-0-2');
    s.emit(makeView({ current: 1 }));
    expect(game!.ui.targets).toEqual([]);
    expect(q(root, 'value-picker')).toBeNull();
  });

  it('animates newly cut wires once', () => {
    const s = new FakeSession(makeView());
    mount(s);
    expect(root.querySelectorAll('.just-cut')).toHaveLength(0);
    const next = makeView();
    next.seats[0].stands[0][0] = { cut: true, wire: { color: 'blue', sort: 1 } };
    s.emit(next);
    expect(q(root, 'wire-0-0-0')!.className).toContain('just-cut');
    click(root, 'wire-1-0-2'); // any re-render
    expect(q(root, 'wire-0-0-0')!.className).not.toContain('just-cut');
  });

  it('play again (host) calls session.start(); guests have no button', () => {
    const s = new FakeSession(makeOverView(), { host: true, seats: [seat(0, 'Ada'), seat(1, 'Bob', { isAI: true, isHost: false })] });
    mount(s);
    click(root, 'play-again');
    expect(s.start).toHaveBeenCalledOnce();

    game!.dispose();
    const guest = new FakeSession(makeOverView({ me: 1 }), { seats: [seat(0, 'Ada'), seat(1, 'Bob')] });
    mount(guest);
    expect(q(root, 'play-again')).toBeNull();
  });

  it('play again failure shows a toast', () => {
    const s = new FakeSession(makeOverView(), { host: true });
    s.startResult = { ok: false, error: 'Teammate left.' };
    mount(s);
    click(root, 'play-again');
    expect(q(root, 'toast')!.textContent).toContain('Teammate left.');
  });

  it('back to lobby', () => {
    mount(new FakeSession(makeOverView()));
    click(root, 'back-to-lobby');
    expect(callbacks.backToLobby).toHaveBeenCalledOnce();
  });

  it('chat: sends trimmed text, renders history, survives re-renders', () => {
    const s = new FakeSession(makeView());
    mount(s);
    expect(q(root, 'chat-log')).not.toBeNull();
    typeInto(root, 'chat-input', '  hi Bob  ');
    click(root, 'chat-send');
    expect(s.sentChat).toEqual(['hi Bob']);
    expect((q(root, 'chat-input') as HTMLInputElement).value).toBe('');

    click(root, 'chat-send'); // empty: ignored
    expect(s.sentChat).toHaveLength(1);

    s.chat({ from: 1, name: 'Bob', text: 'I have a <b>7</b>' });
    s.chat({ from: 0, name: 'Ada', text: 'nice' });
    const log = q(root, 'chat-log')!;
    expect(log.textContent).toContain('I have a <b>7</b>'); // text, never HTML
    expect(log.querySelector('b')).toBeNull();
    expect(log.textContent).toContain('Ada (you)');

    typeInto(root, 'chat-input', 'draft');
    s.emit(makeView({ current: 1 }));
    expect((q(root, 'chat-input') as HTMLInputElement).value).toBe('draft');
  });
});
