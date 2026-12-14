import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db';
import {
  deleteChat,
  getChat,
  listChats,
  renameChat,
  saveChat,
} from '@/server/chats';
import { softDeleteUser } from '@/server/users';
import { createUser, resetDb } from '../../test/factories';

const ID = 'b7a0a7a2-1111-4222-8333-444455556666';
const chat = (title = 'Ramen video', text = 'ramen') => ({
  mode: 'text',
  title,
  turns: [{ id: 't1', role: 'user', text, attachments: [] }],
});

beforeEach(resetDb);

describe('studio chats', () => {
  it('saves, updates and lists a chat', async () => {
    const user = await createUser();
    await saveChat(user.id, ID, chat());
    await saveChat(user.id, ID, chat('Ramen video', 'spicy \u0000ramen'));

    expect(await listChats(user.id)).toMatchObject([
      { id: ID, mode: 'text', title: 'Ramen video' },
    ]);
    expect((await getChat(user.id, ID)).turns).toEqual(
      chat('', 'spicy ramen').turns,
    );
  });

  it("keeps the user's own title when the chat is saved again", async () => {
    const user = await createUser();
    await saveChat(user.id, ID, chat());
    await saveChat(user.id, ID, chat('Better automatic title'));
    expect((await getChat(user.id, ID)).title).toBe('Better automatic title');

    await renameChat(user.id, ID, { title: ' Mine ' });
    await saveChat(user.id, ID, chat('Another one'));
    expect((await getChat(user.id, ID)).title).toBe('Mine');
  });

  it("never reads or changes another user's chat", async () => {
    const [owner, other] = [await createUser(), await createUser()];
    await saveChat(owner.id, ID, chat());

    const denied = { statusCode: 404 };
    await expect(getChat(other.id, ID)).rejects.toMatchObject(denied);
    await expect(saveChat(other.id, ID, chat('Stolen'))).rejects.toMatchObject(
      denied,
    );
    await expect(
      renameChat(other.id, ID, { title: 'Stolen' }),
    ).rejects.toMatchObject(denied);
    await expect(deleteChat(other.id, ID)).rejects.toMatchObject(denied);
    expect(await listChats(other.id)).toEqual([]);
    expect((await getChat(owner.id, ID)).title).toBe('Ramen video');
  });

  it.each([
    ['nothing', null],
    ['an unknown tab', { ...chat(), mode: 'admin' }],
    ['no turns', { ...chat(), turns: [] }],
    ['turns that are not turns', { ...chat(), turns: ['x'] }],
  ])('refuses %s', async (_what, body) => {
    const user = await createUser();
    await expect(saveChat(user.id, ID, body)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('goes with a deleted account', async () => {
    const user = await createUser();
    await saveChat(user.id, ID, chat());
    await softDeleteUser(user.clerk_id);
    expect(await db.chat.count()).toBe(0);
  });
});
