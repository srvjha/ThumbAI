import 'server-only';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from '@/db';
import { ApiError } from '@/server/errors';

/** Studio conversations, always scoped to the user who owns them. */

const MAX_CHATS_LISTED = 200;
const MAX_CHAT_CHARS = 1_000_000;

const title = z.string().trim().min(1).max(200);

const saveSchema = z.object({
  mode: z.enum(['text', 'image', 'blog']),
  title,
  turns: z
    .array(z.object({ id: z.string(), role: z.string() }).passthrough())
    .min(1)
    .max(500),
});

const CHAT_ID = /^[\w-]{8,64}$/;

const notFound = () => new ApiError('Chat not found', 404);

export const listChats = (userId: string) =>
  db.chat.findMany({
    where: { user_id: userId },
    select: { id: true, mode: true, title: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
    take: MAX_CHATS_LISTED,
  });

export const getChat = async (userId: string, id: string) => {
  const chat = await db.chat.findFirst({
    where: { id, user_id: userId },
    select: { id: true, mode: true, title: true, turns: true },
  });
  if (!chat) throw notFound();
  return chat;
};

/** Creates or replaces a chat. The browser picks the id. */
export const saveChat = async (userId: string, id: string, body: unknown) => {
  if (!CHAT_ID.test(id)) throw new ApiError('Bad chat id', 400);
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) throw new ApiError('Bad chat', 400);

  const json = JSON.stringify(parsed.data.turns);
  if (json.length > MAX_CHAT_CHARS) {
    throw new ApiError('This chat is too long to save. Start a new one.', 413);
  }
  // Postgres JSON can't hold a null character.
  const turns = JSON.parse(json.replaceAll('\\u0000', ''));

  const { count } = await db.chat.updateMany({
    where: { id, user_id: userId },
    data: { turns },
  });
  if (count > 0) {
    await db.chat.updateMany({
      where: { id, user_id: userId, renamed: false },
      data: { title: parsed.data.title },
    });
    return;
  }
  try {
    await db.chat.create({
      data: {
        id,
        user_id: userId,
        mode: parsed.data.mode,
        title: parsed.data.title,
        turns,
      },
    });
  } catch (err) {
    // The id exists but isn't this user's.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      throw notFound();
    }
    throw err;
  }
};

export const renameChat = async (userId: string, id: string, body: unknown) => {
  const parsed = z.object({ title }).safeParse(body);
  if (!parsed.success) {
    throw new ApiError('A title of up to 200 characters is needed', 400);
  }
  const { count } = await db.chat.updateMany({
    where: { id, user_id: userId },
    data: { title: parsed.data.title, renamed: true },
  });
  if (count === 0) throw notFound();
};

/** The images stay in the library; only the conversation goes. */
export const deleteChat = async (userId: string, id: string) => {
  const { count } = await db.chat.deleteMany({
    where: { id, user_id: userId },
  });
  if (count === 0) throw notFound();
};
