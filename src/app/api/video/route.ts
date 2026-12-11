import { NextRequest, NextResponse } from 'next/server';
import { ApiResponse } from '@/utils/ApiResponse';
import { requireUser } from '@/server/auth';
import { apiErrorResponse } from '@/server/errors';
import { createVideoBrief } from '@/server/videoBrief';

/** Gemini takes a while to watch a long video. */
export const maxDuration = 180;

/** Reads a YouTube video and suggests thumbnail ideas. Takes no credits. */
export const POST = async (req: NextRequest) => {
  try {
    const user = await requireUser();
    const brief = await createVideoBrief(user, (await req.json()) ?? {});
    return NextResponse.json(new ApiResponse(200, brief, 'Video read'));
  } catch (error) {
    return apiErrorResponse(error);
  }
};
