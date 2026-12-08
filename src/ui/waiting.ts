import { SESSION_PLAYERS, type SessionStatus, type SetupConfig, type TableSeat } from '../engine/types';
import { clear, h } from './dom';
import { setupSummary } from './rules';

export interface WaitingModel {
  code: string;
  link: string;
  seats: TableSeat[];
  myId: number;
  isHost: boolean;
  status: SessionStatus;
  setup: SetupConfig | null;
  error: string | null;
  starting: boolean;
}

export interface WaitingHandlers {
  start(): void;
  leave(): void;
}

/** Pre-game waiting room for an online table (host and guest). */
export function renderWaitingRoom(root: HTMLElement, m: WaitingModel, handlers: WaitingHandlers): void {
  clear(root);
  const host = m.seats.find((s) => s.isHost);
  const hostLabel = host?.name || 'the host';
  const filled = m.seats.filter((s) => s.connected).length;
  const enough = m.seats.length >= SESSION_PLAYERS && filled >= SESSION_PLAYERS;

  const copyBtn = h('button', { type: 'button', class: 'btn btn-small', testid: 'copy-link', text: 'Copy link' });
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(m.link);
      copyBtn.textContent = 'Copied!';
    } catch {
      copyBtn.textContent = 'Copy failed: select the link';
    }
  });

  const list = h('ul', { class: 'seat-list', testid: 'seat-list', 'aria-label': 'Players at the table' });
  const sorted = [...m.seats].sort((a, b) => a.id - b.id);
  for (const seat of sorted) {
    list.appendChild(
      h(
        'li',
        { class: `seat-row${seat.connected ? '' : ' is-gone'}${seat.id === m.myId ? ' is-me' : ''}`, testid: `seat-row-${seat.id}` },
        h('span', { class: 'seat-num', 'aria-hidden': 'true', text: seat.id + 1 }),
        h('span', { class: 'seat-row-name', text: seat.name }),
        seat.isHost ? h('span', { class: 'badge', text: 'host' }) : null,
        seat.id === m.myId ? h('span', { class: 'badge badge-you', text: 'you' }) : null,
        seat.isAI ? h('span', { class: 'badge', text: 'AI' }) : null,
        seat.connected ? null : h('span', { class: 'badge badge-warn', text: 'disconnected' }),
      ),
    );
  }
  for (let i = sorted.length; i < SESSION_PLAYERS; i++) {
    list.appendChild(h('li', { class: 'seat-row seat-empty' }, h('span', { class: 'seat-num', 'aria-hidden': 'true', text: i + 1 }), h('span', { class: 'muted', text: 'Open seat: waiting for your teammate…' })));
  }

  let footer: HTMLElement;
  if (m.status === 'disconnected') {
    footer = h('p', { class: 'form-error', role: 'alert', testid: 'waiting-error', text: 'Lost the connection to the table.' });
  } else if (m.isHost) {
    footer = h(
      'div',
      { class: 'waiting-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-primary',
        testid: 'start-btn',
        disabled: !enough || m.starting,
        onclick: () => handlers.start(),
        text: 'Start game',
      }),
      h('span', { class: 'muted', testid: 'start-hint', text: enough ? 'Both seats filled. Start when ready.' : 'Share the link: the Start button unlocks when your teammate joins.' }),
    );
  } else {
    footer = h('p', { class: 'waiting', role: 'status', testid: 'waiting-host' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), `Waiting for ${hostLabel} to start…`);
  }

  root.appendChild(
    h(
      'main',
      { class: 'lobby waiting-room', testid: 'waiting-room' },
      h('header', { class: 'lobby-head' }, h('h1', { text: 'Waiting room' })),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'share-title' },
        h('h2', { id: 'share-title' }, 'Table code ', h('strong', { class: 'table-code', testid: 'table-code', text: m.code })),
        h('p', { class: 'muted', text: 'Send this link to your teammate:' }),
        h('div', { class: 'share' }, h('a', { class: 'share-link', href: m.link, testid: 'share-link', target: '_blank', rel: 'noopener', text: m.link }), copyBtn),
        m.setup ? h('p', { class: 'muted', testid: 'waiting-setup' }, 'Bomb: ', h('strong', { text: setupSummary(m.setup) })) : null,
      ),
      h(
        'section',
        { class: 'lobby-section', 'aria-labelledby': 'seats-title' },
        h('h2', { id: 'seats-title', testid: 'seat-count', text: `Seats ${m.seats.length}/${SESSION_PLAYERS}` }),
        list,
        footer,
        m.error ? h('p', { class: 'form-error', role: 'alert', testid: 'start-error', text: m.error }) : null,
      ),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn btn-ghost', testid: 'leave-table', onclick: () => handlers.leave(), text: 'Leave table' })),
    ),
  );
}
