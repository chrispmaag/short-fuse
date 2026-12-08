// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry, PendingChoice, PlayerView } from '../../src/engine/types';
import { mountGame, type GameController } from '../../src/ui/game';
import { logSentence } from '../../src/ui/format';
import { lastTurnRefs } from '../../src/ui/rules';
import { createUiState, type UiState } from '../../src/ui/state';
import { renderTable } from '../../src/ui/table';
import { FakeSession, card, click, flush, makeBobView, makeHandlers, makeView, q } from './fixtures';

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

function render(view: PlayerView, ui: Partial<UiState> = {}) {
  const handlers = makeHandlers();
  renderTable(root, view, { ...createUiState(), ...ui }, handlers);
  return handlers;
}
const mount = (view: PlayerView) => {
  const s = new FakeSession(view);
  game = mountGame(root, s, { backToLobby: vi.fn() });
  return s;
};
const btn = (id: string) => q(root, id) as HTMLButtonElement;
const all = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];

describe('equipment row', () => {
  it('shows each card with value, name, timing, text and state', () => {
    render(makeView({ equipment: [card('markerPen'), card('tripleScanner', { unlocked: false }), card('fuseRewind', { used: true })] }));
    const pen = q(root, 'equip-markerPen')!;
    expect(pen.getAttribute('data-state')).toBe('ready');
    expect(pen.textContent).toContain('Marker Pen');
    expect(pen.textContent).toContain('Place an info token on one of your own uncut blue wires.');
    expect(pen.textContent).toContain('Any time');
    expect(q(root, 'equip-tripleScanner')!.getAttribute('data-state')).toBe('locked');
    expect(q(root, 'equip-fuseRewind')!.getAttribute('data-state')).toBe('used');
    expect(btn('equip-use-markerPen').disabled).toBe(false);
    expect(btn('equip-use-tripleScanner').disabled).toBe(true);
    expect(btn('equip-use-tripleScanner').textContent).toBe('Locked: cut two 3s');
    expect(btn('equip-use-fuseRewind').disabled).toBe(true);
    expect(btn('equip-use-fuseRewind').textContent).toBe('Used');
  });

  it('says when there is no equipment', () => {
    render(makeView({ equipment: [] }));
    expect(q(root, 'equip-empty')!.textContent).toBe('No equipment this game.');
  });

  it('anytime cards work off-turn; yourTurn/startOfTurn cards do not', () => {
    render(makeView({ current: 1, equipment: [card('markerPen'), card('handOff'), card('shockAbsorber'), card('tripleScanner')] }));
    expect(btn('equip-use-markerPen').disabled).toBe(false);
    expect(btn('equip-use-handOff').disabled).toBe(true);
    expect(btn('equip-use-handOff').textContent).toBe('Your turn only');
    expect(btn('equip-use-shockAbsorber').disabled).toBe(true);
    expect(btn('equip-use-tripleScanner').disabled).toBe(true);
  });

  it('no card is usable during setup, a pending choice, or with nothing to do', () => {
    render(makeView({ phase: 'setup', equipment: [card('markerPen')] }));
    expect(btn('equip-use-markerPen').disabled).toBe(true);
    const pending: PendingChoice = { kind: 'scannerInfo', chooser: 1, actor: 0, value: 2, options: [{ player: 1, stand: 0, slot: 1 }, { player: 1, stand: 0, slot: 2 }] };
    render(makeView({ pending, equipment: [card('markerPen')] }));
    expect(btn('equip-use-markerPen').disabled).toBe(true);
    render(makeView({ mistakes: 0, equipment: [card('fuseRewind'), card('recharge')] }));
    expect(btn('equip-use-fuseRewind').textContent).toBe('No mistakes to undo');
    expect(btn('equip-use-recharge').disabled).toBe(true);
  });
});

describe('equipment flows produce the right intents', () => {
  it('Marker Pen: card, then one of my blue wires', async () => {
    const s = mount(makeView());
    click(root, 'equip-use-markerPen');
    expect(q(root, 'equip-panel')!.getAttribute('data-equip')).toBe('markerPen');
    expect(btn('wire-0-0-3').disabled).toBe(true); // yellow
    expect(btn('wire-1-0-2').disabled).toBe(true); // teammate
    click(root, 'wire-0-0-0');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'markerPen', at: { stand: 0, slot: 0 } } }]);
  });

  it('Marker Pen also works on the teammate’s turn', async () => {
    const s = mount(makeView({ current: 1 }));
    click(root, 'equip-use-markerPen');
    click(root, 'wire-0-1-2');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'markerPen', at: { stand: 1, slot: 2 } } }]);
  });

  it('Match Tag: only left wires of equal pairs are clickable', async () => {
    const s = mount(makeView({ equipment: [card('matchTag')] }));
    click(root, 'equip-use-matchTag');
    // Ada A = [1, 1, 2, Y, 3], B = [3, 4(cut), 4, 4]
    expect(btn('wire-0-0-0').disabled).toBe(false); // 1 = 1
    expect(btn('wire-0-0-1').disabled).toBe(true); // 1 vs 2
    expect(btn('wire-0-1-1').disabled).toBe(false); // cut 4 = 4 (one may be cut)
    click(root, 'wire-0-1-2');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'matchTag', at: { stand: 1, slot: 2 } } }]);
  });

  it('Mismatch Tag: left wire of a differing pair', async () => {
    const s = mount(makeView({ equipment: [card('mismatchTag')] }));
    click(root, 'equip-use-mismatchTag');
    expect(btn('wire-0-0-0').disabled).toBe(true);
    click(root, 'wire-0-0-1');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'mismatchTag', at: { stand: 0, slot: 1 } } }]);
  });

  it('Fuse Rewind and Shock Absorber: one click', async () => {
    const s = mount(makeView({ equipment: [card('fuseRewind'), card('shockAbsorber')] }));
    click(root, 'equip-use-fuseRewind');
    await flush();
    click(root, 'equip-use-shockAbsorber');
    await flush();
    expect(s.intents).toEqual([
      { type: 'useEquipment', use: { id: 'fuseRewind' } },
      { type: 'useEquipment', use: { id: 'shockAbsorber' } },
    ]);
  });

  it('Shock Absorber active: HUD shows shielded and the card is blocked', () => {
    render(makeView({ stabilized: true, equipment: [card('shockAbsorber')] }));
    expect(q(root, 'shielded')).not.toBeNull();
    expect(btn('equip-use-shockAbsorber').disabled).toBe(true);
    render(makeView());
    expect(q(root, 'shielded')).toBeNull();
  });

  it('Recharge: pick seats with a spent scanner, then confirm', async () => {
    const v = makeView({ equipment: [card('recharge')] });
    v.seats[0].scannerUsed = true;
    v.seats[1].scannerUsed = true;
    const s = mount(v);
    click(root, 'equip-use-recharge');
    expect(q(root, 'equip-seat-0')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, 'equip-seat-1')!.getAttribute('aria-pressed')).toBe('true');
    click(root, 'equip-seat-0'); // deselect me
    click(root, 'equip-confirm');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'recharge', seats: [1] } }]);
  });

  it('Team Ping: number picker 1..blueMax', async () => {
    const s = mount(makeView({ equipment: [card('teamPing')] }));
    click(root, 'equip-use-teamPing');
    expect(all('[data-testid^="ping-value-"]')).toHaveLength(4);
    click(root, 'ping-value-3');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'teamPing', value: 3 } }]);
  });

  it('Hand Off: pick the teammate', async () => {
    const s = mount(makeView({ equipment: [card('handOff')] }));
    click(root, 'equip-use-handOff');
    expect(q(root, 'equip-seat-0')).toBeNull();
    click(root, 'equip-seat-1');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'handOff', next: 1 } }]);
  });

  it('Wire Swap: my uncut wire, then the teammate', async () => {
    const s = mount(makeView({ equipment: [card('wireSwap')] }));
    click(root, 'equip-use-wireSwap');
    expect(q(root, 'equip-seat-1')).toBeNull();
    expect(btn('wire-0-1-1').disabled).toBe(true); // cut
    click(root, 'wire-0-0-3');
    expect(q(root, 'wire-0-0-3')!.className).toContain('is-selected');
    click(root, 'equip-seat-1');
    await flush();
    expect(s.intents).toEqual([{ type: 'useEquipment', use: { id: 'wireSwap', give: { stand: 0, slot: 3 }, with: 1 } }]);
  });

  it('cancel leaves equipment mode; clicking Use again also cancels', () => {
    mount(makeView());
    click(root, 'equip-use-markerPen');
    click(root, 'equip-cancel');
    expect(q(root, 'equip-panel')).toBeNull();
    click(root, 'equip-use-markerPen');
    click(root, 'equip-use-markerPen');
    expect(q(root, 'equip-panel')).toBeNull();
  });

  it('a locked or used card does nothing when clicked', async () => {
    const s = mount(makeView({ equipment: [card('fuseRewind', { unlocked: false }), card('teamPing', { used: true })] }));
    btn('equip-use-fuseRewind').click();
    btn('equip-use-teamPing').click();
    await flush();
    expect(s.intents).toEqual([]);
    expect(q(root, 'equip-panel')).toBeNull();
  });
});

describe('detectors and the Either-Or Probe', () => {
  it('detector buttons appear only when available', () => {
    render(makeView());
    expect(q(root, 'detector-scanner')).not.toBeNull();
    expect(q(root, 'detector-triple')).toBeNull(); // locked
    expect(q(root, 'detector-sweep')).toBeNull();
    expect(q(root, 'probe-toggle')).toBeNull();
    render(makeView({ equipment: [card('tripleScanner'), card('standSweep'), card('eitherOrProbe')] }));
    expect(q(root, 'detector-triple')).not.toBeNull();
    expect(q(root, 'detector-sweep')).not.toBeNull();
    expect(q(root, 'probe-toggle')).not.toBeNull();
    render(makeView({ current: 1, equipment: [card('tripleScanner'), card('standSweep'), card('eitherOrProbe')] }));
    expect(q(root, 'detector-triple')).toBeNull();
    expect(q(root, 'probe-toggle')).toBeNull();
  });

  it('Triple Scanner: three targets, no yellow in the picker', async () => {
    const s = mount(makeView({ equipment: [card('tripleScanner')] }));
    click(root, 'detector-triple');
    click(root, 'wire-1-0-1');
    click(root, 'wire-1-0-2');
    click(root, 'cut-value-2');
    expect(q(root, 'cut-value-yellow')).toBeNull();
    expect(btn('confirm-cut').disabled).toBe(true);
    click(root, 'wire-1-0-3');
    expect(btn('confirm-cut').disabled).toBe(false);
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([
      {
        type: 'dualCut',
        targets: [
          { player: 1, stand: 0, slot: 1 },
          { player: 1, stand: 0, slot: 2 },
          { player: 1, stand: 0, slot: 3 },
        ],
        value: 2,
        detector: 'triple',
      },
    ]);
  });

  it('the card’s Use button arms the detector too', () => {
    mount(makeView({ equipment: [card('tripleScanner')] }));
    click(root, 'equip-use-tripleScanner');
    expect(q(root, 'detector-triple')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(root, 'equip-tripleScanner')!.className).toContain('is-armed');
  });

  it('Stand Sweep: one click selects every uncut wire of that stand', async () => {
    const s = mount(makeView({ equipment: [card('standSweep')] }));
    click(root, 'detector-sweep');
    click(root, 'wire-1-1-2'); // Bob stand B: slot 4 is cut
    expect(game!.ui.targets.map((t) => t.slot)).toEqual([0, 1, 2, 3]);
    click(root, 'cut-value-3');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([
      {
        type: 'dualCut',
        targets: [0, 1, 2, 3].map((slot) => ({ player: 1, stand: 1, slot })),
        value: 3,
        detector: 'sweep',
      },
    ]);
  });

  it('Either-Or Probe: a second value from values I hold; no `own`', async () => {
    const s = mount(makeView({ equipment: [card('eitherOrProbe')] }));
    click(root, 'probe-toggle');
    click(root, 'wire-1-0-2');
    click(root, 'cut-value-2');
    expect(q(root, 'cut-value2-2')).toBeNull(); // can't repeat the first value
    expect(btn('confirm-cut').disabled).toBe(true);
    click(root, 'cut-value2-yellow');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([{ type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 2 }], value: 2, value2: 'yellow' }]);
  });

  it('probe combines with the Dual Scanner', async () => {
    const s = mount(makeView({ equipment: [card('eitherOrProbe')] }));
    click(root, 'scanner-toggle');
    click(root, 'probe-toggle');
    click(root, 'wire-1-0-0');
    click(root, 'wire-1-0-1');
    click(root, 'cut-value-1');
    click(root, 'cut-value2-4');
    click(root, 'confirm-cut');
    await flush();
    expect(s.intents).toEqual([
      { type: 'dualCut', targets: [{ player: 1, stand: 0, slot: 0 }, { player: 1, stand: 0, slot: 1 }], value: 1, value2: 4, detector: 'scanner' },
    ]);
  });
});

describe('pending choices with N options and Wire Swap', () => {
  it('scannerCut with three matches offers choose-0..2 to the chooser', async () => {
    const pending: PendingChoice = {
      kind: 'scannerCut',
      chooser: 1,
      actor: 0,
      value: 2,
      options: [2, 3, 4].map((slot) => ({ player: 1 as const, stand: 0, slot })),
    };
    const s = mount(makeBobView({ pending }));
    expect(all('[data-testid^="choose-"]')).toHaveLength(3);
    expect(q(root, 'pending-dialog')!.textContent).toContain('3 of them match');
    click(root, 'choose-2');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 2 }]);
  });

  const swap: PendingChoice = {
    kind: 'swapGive',
    chooser: 0,
    actor: 1,
    value: 0,
    options: [
      { player: 0, stand: 0, slot: 0 },
      { player: 0, stand: 0, slot: 4 },
      { player: 0, stand: 1, slot: 2 },
    ],
  };

  it('swapGive: the chooser clicks one of the offered wires', async () => {
    const s = mount(makeView({ current: 1, pending: swap }));
    const panel = q(root, 'pending-dialog')!;
    expect(panel.getAttribute('data-kind')).toBe('swapGive');
    expect(panel.textContent).toContain('Bob wants to swap');
    expect(root.querySelector('.overlay')).toBeNull(); // not modal: the stands stay clickable
    expect(btn('wire-0-0-1').disabled).toBe(true); // not offered
    click(root, 'wire-0-0-4');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 1 }]);
  });

  it('swapGive: or uses a button', async () => {
    const s = mount(makeView({ current: 1, pending: swap }));
    click(root, 'choose-2');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 2 }]);
  });

  it('swapGive: the actor only waits', () => {
    render(makeBobView({ current: 1, pending: swap }));
    expect(q(root, 'pending-dialog')).toBeNull();
    expect(q(root, 'turn-indicator')!.textContent).toBe('Waiting for Ada to choose…');
  });
});

describe('labels', () => {
  it('renders = / ≠ between the two wires they cover', () => {
    render(
      makeView({
        labels: [
          { kind: 'equal', player: 0, stand: 0, slot: 0 },
          { kind: 'notEqual', player: 1, stand: 1, slot: 2 },
        ],
      }),
    );
    const eq = q(root, 'label-0-0-0')!;
    expect(eq.getAttribute('data-kind')).toBe('equal');
    expect(eq.textContent).toBe('=');
    expect(eq.getAttribute('aria-label')).toBe('A1 and A2: same value');
    expect(q(root, 'label-1-1-2')!.textContent).toBe('≠');
    // Sits in the left wire's cell.
    expect(q(root, 'label-1-1-2')!.parentElement!.contains(q(root, 'wire-1-1-2'))).toBe(true);
  });

  it('an existing label blocks a second tag on the same pair', () => {
    mount(makeView({ equipment: [card('matchTag')], labels: [{ kind: 'equal', player: 0, stand: 0, slot: 0 }] }));
    click(root, 'equip-use-matchTag');
    expect(btn('wire-0-0-0').disabled).toBe(true);
  });
});

describe('last-turn outline', () => {
  const bobMiss: LogEntry = {
    type: 'dualCut',
    turn: 3,
    player: 1,
    targets: [{ player: 0, stand: 0, slot: 4 }],
    value: 2,
    success: false,
    info: { at: { player: 0, stand: 0, slot: 4 }, value: 3 },
    mistakes: 1,
  };

  it('outlines the two wires of the teammate’s successful cut', () => {
    render(makeView());
    expect(all('[data-last="true"]').map((e) => e.getAttribute('data-testid')).sort()).toEqual(['wire-0-1-1', 'wire-1-1-4']);
    expect(q(root, 'wire-0-1-1')!.className).toContain('is-lastturn');
  });

  it('outlines the info-token wire on a miss, and solo/reveal wires', () => {
    const base = makeView();
    expect(lastTurnRefs({ ...base, log: [...base.log, bobMiss] })).toEqual([{ player: 0, stand: 0, slot: 4 }]);
    const solo: LogEntry = { type: 'soloCut', turn: 4, player: 1, value: 2, wires: [{ player: 1, stand: 0, slot: 2 }, { player: 1, stand: 0, slot: 3 }] };
    expect(lastTurnRefs({ ...base, log: [...base.log, solo] })).toHaveLength(2);
    // Their equipment use after the cut doesn't hide the outline.
    const ping: LogEntry = { type: 'equipment', turn: 4, player: 1, id: 'teamPing', ping: { value: 3, answers: [[true, false], [false, true]] } };
    expect(lastTurnRefs({ ...base, log: [...base.log, solo, ping] })).toHaveLength(2);
  });

  it('clears once I act (any later entry of mine)', () => {
    const base = makeView();
    const mine: LogEntry = { type: 'equipment', turn: 3, player: 0, id: 'fuseRewind', mistakes: 0 };
    render({ ...base, log: [...base.log, mine] });
    expect(all('[data-last="true"]')).toHaveLength(0);
    // From Bob's seat my turn-2 cut is the one to outline... his own latest cut means nothing to show.
    render(makeBobView());
    expect(all('[data-last="true"]')).toHaveLength(0);
  });
});

describe('equipment log lines', () => {
  const v = makeView();
  const line = (e: LogEntry) => logSentence(v, e);
  it('covers every card in plain English', () => {
    expect(line({ type: 'equipment', turn: 3, player: 1, id: 'markerPen', info: { at: { player: 1, stand: 0, slot: 1 }, value: 1 } })).toBe(
      'Bob used Marker Pen: info token on their wire A2 (1).',
    );
    expect(line({ type: 'equipment', turn: 3, player: 0, id: 'matchTag', label: { kind: 'equal', player: 0, stand: 1, slot: 2 } })).toBe(
      'You used Match Tag: your wires B3 and B4 are the same value.',
    );
    expect(line({ type: 'equipment', turn: 3, player: 1, id: 'mismatchTag', label: { kind: 'notEqual', player: 1, stand: 0, slot: 0 } })).toContain('different values');
    expect(line({ type: 'equipment', turn: 3, player: 0, id: 'fuseRewind', mistakes: 0 })).toBe('You used Fuse Rewind: detonator back to 0/2.');
    expect(line({ type: 'equipment', turn: 3, player: 1, id: 'recharge', seats: [0, 1] })).toBe('Bob used Recharge: Dual Scanner recharged for you and Bob.');
    expect(line({ type: 'equipment', turn: 3, player: 1, id: 'teamPing', ping: { value: 7, answers: [[true, false], [false, true]] } })).toBe(
      "Bob used Team Ping for 7: your stand A YES, your stand B no, Bob's stand A no, Bob's stand B YES.",
    );
    expect(line({ type: 'equipment', turn: 3, player: 0, id: 'shockAbsorber' })).toContain('Shock Absorber');
    expect(line({ type: 'equipment', turn: 3, player: 1, id: 'handOff', next: 0 })).toBe('Bob used Hand Off: you go next.');
    expect(
      line({
        type: 'equipment',
        turn: 3,
        player: 0,
        id: 'wireSwap',
        swap: { given: { from: { player: 0, stand: 0, slot: 3 }, to: { player: 1, stand: 1, slot: 2 } }, received: { from: { player: 1, stand: 0, slot: 1 }, to: { player: 0, stand: 0, slot: 1 } } },
      }),
    ).toBe("You used Wire Swap: your A4 moved to Bob's B3, and Bob's A2 moved to your A2.");
  });

  it('describes detectors, the probe and the Shock Absorber on cuts', () => {
    expect(
      line({ type: 'dualCut', turn: 3, player: 0, targets: [0, 1, 2].map((slot) => ({ player: 1 as const, stand: 0, slot })), value: 2, success: true, cutTarget: { player: 1, stand: 0, slot: 2 }, cutOwn: { player: 0, stand: 0, slot: 2 }, mistakes: 1, detector: 'triple', equipment: ['tripleScanner'] }),
    ).toBe("You used the Triple Scanner on Bob's wires A1, A2 and A3, naming 2: correct on A3! Two 2s cut, revealing your A3.");
    expect(
      line({ type: 'dualCut', turn: 3, player: 1, targets: [{ player: 0, stand: 0, slot: 0 }], value: 3, value2: 4, success: false, stabilized: true, info: { at: { player: 0, stand: 0, slot: 0 }, value: 1 }, mistakes: 1 }),
    ).toBe('Bob named 3 or 4 with the Either-Or Probe on your wire A1: wrong, but the Shock Absorber held (no mistake). Info token: A1 is a 1.');
  });
});

describe('reveal choice after a hit (ownCut)', () => {
  // Ada (me) just named 4 correctly; she holds two uncut 4s (B3, B4).
  const ownCut: PendingChoice = {
    kind: 'ownCut',
    chooser: 0,
    actor: 0,
    value: 4,
    options: [
      { player: 0, stand: 1, slot: 2 },
      { player: 0, stand: 1, slot: 3 },
    ],
  };

  it('the chooser gets a non-modal panel with position buttons and highlighted wires', () => {
    render(makeView({ pending: ownCut }));
    const panel = q(root, 'pending-dialog')!;
    expect(panel.getAttribute('data-kind')).toBe('ownCut');
    expect(panel.textContent).toContain('Choose which of your 4s to reveal');
    expect(panel.textContent).toContain('tells your teammate');
    expect(root.querySelector('.overlay')).toBeNull();
    expect(q(root, 'choose-0')!.textContent).toBe('B3');
    expect(q(root, 'choose-1')!.textContent).toBe('B4');
    expect(q(root, 'wire-0-1-2')!.className).toContain('is-option');
    expect(btn('wire-0-1-2').disabled).toBe(false);
    expect(btn('wire-0-0-0').disabled).toBe(true);
    expect(q(root, 'turn-indicator')!.textContent).toBe('Correct! Choose which wire to reveal');
  });

  it('clicking an offered wire sends the matching choose intent', async () => {
    const s = mount(makeView({ pending: ownCut }));
    click(root, 'wire-0-1-3');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 1 }]);
  });

  it('the button sends the same intent', async () => {
    const s = mount(makeView({ pending: ownCut }));
    click(root, 'choose-0');
    await flush();
    expect(s.intents).toEqual([{ type: 'choose', option: 0 }]);
  });

  it('the other seat sees only who is choosing (options are private)', () => {
    render(makeBobView({ pending: { ...ownCut, options: [] } }));
    expect(q(root, 'pending-dialog')).toBeNull();
    expect(q(root, 'choose-0')).toBeNull();
    expect(q(root, 'turn-indicator')!.textContent).toBe('Ada is choosing which wire to reveal…');
    expect(q(root, 'hint')!.textContent).toBe('Ada is choosing which wire to reveal…');
    expect(all('button.wire:not(:disabled)')).toHaveLength(0);
  });
});
