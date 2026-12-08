import { describe, expect, it } from 'vitest';
import { mergeMessages, type Message } from './messages';

const now = Date.now() / 1000;
function msg(overrides: Partial<Message>): Message {
  return {
    id: 'real-id',
    localKey: 'temp-id',
    channelId: 'chan',
    senderId: 'me',
    senderName: 'Me',
    content: 'hello',
    messageType: 'text',
    status: 'sent',
    replyToId: null,
    pinned: false,
    reactions: [],
    attachments: [],
    editedAt: null,
    createdAt: now,
    disappearsAt: null,
    isOwn: true,
    clientSentAt: now,
    ...overrides,
  };
}

describe('mergeMessages optimistic send', () => {
  it('keeps the optimistic message through empty, locked, and confirmed syncs', () => {
    const optimistic = msg({ id: 'temp-id', status: 'sending', clientSentAt: undefined });
    expect(mergeMessages([optimistic], [], { keepAllLocal: false, currentUserId: 'me' })).toHaveLength(1);

    const sent = msg({ id: 'real-id', status: 'sent' });
    const afterEmpty = mergeMessages([sent], [], { keepAllLocal: false, currentUserId: 'me' });
    expect(afterEmpty).toHaveLength(1);
    expect(afterEmpty[0].content).toBe('hello');

    const locked = msg({ id: 'real-id', status: 'locked', content: null });
    const afterLocked = mergeMessages([sent], [locked], { keepAllLocal: true, currentUserId: 'me' });
    expect(afterLocked).toHaveLength(1);
    expect(afterLocked[0].content).toBe('hello');
    expect(afterLocked[0].status).toBe('sent');

    const confirmed = msg({ id: 'real-id', status: 'sent', content: 'hello' });
    const afterConfirmed = mergeMessages([sent], [confirmed], { keepAllLocal: true, currentUserId: 'me' });
    expect(afterConfirmed).toHaveLength(1);
    expect(afterConfirmed[0].id).toBe('real-id');
    expect(afterConfirmed[0].content).toBe('hello');
  });
});
