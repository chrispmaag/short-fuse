import { MAX_CHAT_LENGTH, type ChatMessage, type GameSession } from '../engine/types';
import { clear, h } from './dom';

/**
 * Persistent chat panel. Mounted once per session (outside the re-rendered
 * table) so the draft text and focus survive game updates.
 */
export function mountChat(container: HTMLElement, session: GameSession): () => void {
  const list = h('ol', { class: 'chat-log', testid: 'chat-log', 'aria-live': 'polite', 'aria-label': 'Chat messages' });
  const empty = h('p', { class: 'muted chat-empty', text: 'Say hi to your teammate. Coordinate, but no peeking!' });
  const input = h('input', {
    type: 'text',
    class: 'chat-input',
    testid: 'chat-input',
    maxlength: MAX_CHAT_LENGTH,
    autocomplete: 'off',
    placeholder: 'Message your teammate…',
    'aria-label': 'Chat message',
  });
  const send = h('button', { type: 'submit', class: 'btn btn-small', testid: 'chat-send', text: 'Send' });
  const form = h(
    'form',
    {
      class: 'chat-form',
      novalidate: true,
      onsubmit: (e: Event) => {
        e.preventDefault();
        const text = input.value.trim().slice(0, MAX_CHAT_LENGTH);
        if (!text) return;
        session.sendChat(text);
        input.value = '';
        input.focus();
      },
    },
    input,
    send,
  );

  const panel = h('section', { class: 'panel chat', 'aria-labelledby': 'chat-title' }, h('h2', { id: 'chat-title', text: 'Chat' }), empty, list, form);
  container.appendChild(panel);

  const unsub = session.onChat((messages: ChatMessage[]) => {
    clear(list);
    empty.hidden = messages.length > 0;
    for (const m of messages) {
      list.appendChild(
        h(
          'li',
          { class: `chat-msg${m.from === session.me ? ' is-me' : ''}`, testid: `chat-msg-${m.id}` },
          h('span', { class: 'chat-name', text: m.from === session.me ? `${m.name} (you)` : m.name }),
          h('span', { class: 'chat-text', text: m.text }),
        ),
      );
    }
    list.scrollTop = list.scrollHeight;
  });

  return () => {
    unsub();
    panel.remove();
  };
}
