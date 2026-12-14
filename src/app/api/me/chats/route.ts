import { NextResponse } from 'next/server';
import { ApiResponse } from '@/utils/ApiResponse';
import { requireUser } from '@/server/auth';
import { listChats } from '@/server/chats';
import { apiErrorResponse } from '@/server/errors';

/** GET /api/me/chats: the signed-in user's studio chats, latest first. */
export const GET = async () => {
  try {
    const user = await requireUser();
    return NextResponse.json(
      new ApiResponse(200, await listChats(user.id), 'Chats fetched'),
    );
  } catch (err) {
    return apiErrorResponse(err);
  }
};
