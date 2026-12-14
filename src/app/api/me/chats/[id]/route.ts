import { NextRequest, NextResponse } from 'next/server';
import { ApiResponse } from '@/utils/ApiResponse';
import { requireUser } from '@/server/auth';
import { deleteChat, getChat, renameChat, saveChat } from '@/server/chats';
import { apiErrorResponse } from '@/server/errors';
import { enforceRateLimit } from '@/server/rateLimit';

type Context = { params: Promise<{ id: string }> };

const handle =
  (
    action: (userId: string, id: string, req: NextRequest) => Promise<unknown>,
  ) =>
  async (req: NextRequest, { params }: Context) => {
    try {
      const user = await requireUser();
      const data = await action(user.id, (await params).id, req);
      return NextResponse.json(new ApiResponse(200, data ?? null, 'OK'));
    } catch (err) {
      return apiErrorResponse(err);
    }
  };

export const GET = handle(getChat);

export const PUT = handle(async (userId, id, req) => {
  await enforceRateLimit('chat', userId);
  await saveChat(userId, id, await req.json().catch(() => null));
});

export const PATCH = handle(async (userId, id, req) =>
  renameChat(userId, id, await req.json().catch(() => null)),
);

export const DELETE = handle(deleteChat);
