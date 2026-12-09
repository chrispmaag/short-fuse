// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerView } from '../../src/engine/types';
import { logSentence } from '../../src/ui/format';
import { mountGame, type GameController } from '../../src/ui/game';
import { othersClockwise } from '../../src/ui/rules';
import { createUiState, type UiState } from '../../src/ui/state';
import { renderTable } from '../../src/ui/table';
import { FakeSession, HANDS4, HANDS5, NAMES4, NAMES5, card, click, flush, makeHandlers, makeMultiView, q, seat } from './fixtures';

let root: HTMLElement;
let game: GameController | null = null;
beforeEach(() => {
  document.body.innerHTML = '';
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => {
  game?.dispose();
  game = null;
});

const view4 = (o: Partial<PlayerView> = {}) => makeMultiView(HANDS4, 1, NAMES4, o);
const view5 = (o: Partial<PlayerView> = {}) => makeMultiView(HANDS5, 0, NAMES5, o);
function render(view: PlayerView, ui: Partial<UiState> = {}) {
  renderTable(root, view, { ...createUiState(), ...ui }, makeHandlers());
}
function mount(view: PlayerView, s = new FakeSession(view)) {
  game = mountGame(root, s, { backToLobby: vi.fn() });
  return s;
}
const all = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const seatOrder = () => all('section.seat').map((e) => e.getAttribute('data-testid'));
const btn = (id: string) => q(root, id) as HTMLButtonElement;

describe('4-player table', () => {
  it('renders every seat with one stand each; mine last (bottom), others clockwise after me', () => {
    render(view4());
    expect(seatOrder()).toEqual(['seat-2', 'seat-3', 'seat-0', 'seat-1']);
    expect(q(root, 'others')!.className).toContain('others-3');
    for (let p = 0; p < 4; p++) {
      expect(all(`[data-testid^="stand-${p}-"]`)).toHaveLength(1);
      HANDS4[p][0].forEach((_, i) => expect(q(root, `wire-${p}-0-${i}`), `wire-${p}-0-${i}`).not.toBeNull());
    }
    expect(q(root, 'seat-order-2')!.textContent).toBe('+1');
    expect(q(root, 'seat-order-0')!.textContent).toBe('+3');
    expect(q(root, 'captain-0')).not.toBeNull();
    expect(q(root, 'seat-2')!.className).toContain('is-compact');
    expect(q(root, 'seat-1')!.className).not.toContain('is-compact');
    expect(othersClockwise(view4())).toEqual([2, 3, 0]);
  });

  it('privacy holds for every other seat', () => {
    render(view4());
    for (const p of [0, 2, 3]) for (const el of all(`[data-testid^="wire-${p}-"]`)) expect(el.hasAttribute('data-value')).toBe(false);
    expect(q(root, 'wire-1-0-2')!.getAttribute('data-value')).toBe('yellow');
    expect(q(root, 'wire-3-0-0')!.getAttribute('aria-label')).toBe("Eli's wire A1, hidden");
  });

  it('outlines the current seat and marks AI seats', () => {
    const v = view4({ current: 3 });
    const s = new FakeSession(v, { seats: [seat(0, 'Ana'), seat(1, 'Cy'), seat(2, 'Dee', { isAI: true }), seat(3, 'Eli', { isAI: true })] });
    mount(v, s);
    expect(q(root, 'seat-3')!.className).toContain('is-current');
    expect(q(root, 'ai-2')!.textContent).toBe('AI');
    expect(q(root, 'ai-0')).toBeNull();
    expect(q(root, 'turn-indicator')!.getAttribute('data-current')).toBe('3');
  });

  it('detonator gauge scales to the player count', () => {
    render(view4({ mistakes: 2 }));
    expect(q(root, 'mistakes')!.getAttribute('data-limit')).toBe('4');
    expect(all('.det-seg')).toHaveLength(4);
    expect(all('.det-seg.is-lit')).toHaveLength(2);
  });

  it('a plain cut can target the seat before me (non-adjacent in clockwise order)', async () => {
    const s = mount(view4());
    click(root, 'wire-0-0-3');
    click(root, 'cut-value-4');
    expect(btn('confirm-cut').textContent).toBe("Cut Ana's A4 as 4");
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 0, stand: 0, slot: 3 }], value: 4 }]);
  });
});

describe('5-player table', () => {
  it('renders 5 seats, clockwise from the seat after me, mine at the bottom', () => {
    render(view5());
    expect(seatOrder()).toEqual(['seat-1', 'seat-2', 'seat-3', 'seat-4', 'seat-0']);
    expect(q(root, 'others')!.className).toContain('others-4');
    expect(all('[data-testid^="wire-"]')).toHaveLength(19);
    expect(all('.det-seg')).toHaveLength(5);
  });

  it('targets a far teammate and logs names correctly', async () => {
    const s = mount(view5());
    click(root, 'wire-3-0-1');
    click(root, 'cut-value-3');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 3, stand: 0, slot: 1 }], value: 3 }]);
    const v = view5();
    v.seats[2].name = 'AI 2';
    v.seats[3].name = 'Chris';
    expect(logSentence(v, { type: 'dualCut', turn: 4, player: 2, targets: [{ player: 3, stand: 0, slot: 2 }], value: 7, success: false, info: { at: { player: 3, stand: 0, slot: 2 }, value: 3 }, mistakes: 1 })).toBe(
      "AI 2 named 7 on Chris's wire A3: wrong. Detonator 1/5. Info token: A3 is a 3.",
    );
  });

  it('detectors keep targets on one teammate: another seat restarts the selection', async () => {
    const s = mount(view5());
    click(root, 'scanner-toggle');
    click(root, 'wire-1-0-0');
    click(root, 'wire-3-0-1'); // different seat → restart on seat 3
    expect(game!.ui.targets).toEqual([{ player: 3, stand: 0, slot: 1 }]);
    click(root, 'cut-value-2');
    expect(btn('confirm-cut').disabled).toBe(true);
    click(root, 'wire-3-0-0');
    expect(btn('confirm-cut').disabled).toBe(false);
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([
      { type: 'dualCut', targets: [{ player: 3, stand: 0, slot: 1 }, { player: 3, stand: 0, slot: 0 }], value: 2, detector: 'scanner' },
    ]);
  });

  it('a mixed-seat selection is never confirmable', () => {
    render(view5(), { detector: 'scanner', targets: [{ player: 1, stand: 0, slot: 0 }, { player: 3, stand: 0, slot: 1 }], value: 2 });
    expect(btn('confirm-cut').disabled).toBe(true);
  });

  it('Triple Scanner also restarts on another seat', () => {
    mount(view5({ equipment: [card('tripleScanner')] }));
    click(root, 'detector-triple');
    click(root, 'wire-1-0-0');
    click(root, 'wire-1-0-1');
    click(root, 'wire-4-0-0');
    expect(game!.ui.targets).toEqual([{ player: 4, stand: 0, slot: 0 }]);
  });

  it('Stand Sweep works on any teammate’s stand', async () => {
    const s = mount(view5({ equipment: [card('standSweep')] }));
    click(root, 'detector-sweep');
    click(root, 'wire-4-0-1');
    click(root, 'cut-value-1');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [0, 1, 2].map((slot) => ({ player: 4, stand: 0, slot })), value: 1, detector: 'sweep' }]);
  });

  it('seat pickers list every eligible seat', () => {
    const v = view5({ equipment: [card('handOff'), card('wireSwap'), card('recharge')] });
    v.seats[3].remaining = 0; // Dee is out of wires
    v.seats[0].scannerUsed = true;
    v.seats[2].scannerUsed = true;
    v.seats[4].scannerUsed = true;
    mount(v);
    const pickers = () => all('[data-testid^="equip-seat-"]').map((e) => e.getAttribute('data-testid'));

    click(root, 'equip-use-handOff');
    expect(pickers()).toEqual(['equip-seat-1', 'equip-seat-2', 'equip-seat-4']);
    click(root, 'equip-cancel');

    click(root, 'equip-use-wireSwap');
    click(root, 'wire-0-0-0');
    expect(pickers()).toEqual(['equip-seat-1', 'equip-seat-2', 'equip-seat-4']);
    click(root, 'equip-cancel');

    click(root, 'equip-use-recharge');
    expect(pickers()).toEqual(['equip-seat-0', 'equip-seat-2', 'equip-seat-4']);
  });

  it('Recharge allows at most two seats', async () => {
    const v = view5({ equipment: [card('recharge')] });
    for (const p of [1, 2, 4]) v.seats[p].scannerUsed = true;
    const s = mount(v);
    click(root, 'equip-use-recharge');
    click(root, 'equip-seat-4'); // a third pick drops the oldest
    expect(all('[data-testid^="equip-seat-"][aria-pressed="true"]')).toHaveLength(2);
    click(root, 'equip-confirm');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'recharge', seats: [2, 4] } }]);
  });
});

describe('3-player table', () => {
  it('the captain has 2 stands, the others 1', () => {
    const hands = [
      [[1, 2, 3], [3, 4, 4]],
      [[1, 2, 2, 4]],
      [[1, 1, 3, 4]],
    ] as const;
    render(makeMultiView(hands.map((h) => h.map((s) => [...s])), 1, ['Ana', 'Bob', 'Cy'], { captain: 0 }));
    expect(seatOrder()).toEqual(['seat-2', 'seat-0', 'seat-1']);
    expect(all('[data-testid^="stand-0-"]')).toHaveLength(2);
    expect(all('[data-testid^="stand-1-"]')).toHaveLength(1);
    expect(all('[data-testid^="stand-2-"]')).toHaveLength(1);
    expect(q(root, 'hint')!.textContent).toBe('Pick a hidden wire of any teammate to cut.');
  });
});
