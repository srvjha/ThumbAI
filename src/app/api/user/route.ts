import { apiErrorResponse } from '@/server/errors';
import { ApiResponse } from '@/utils/ApiResponse';
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { planLevelOf } from '@/server/planLevel';
import { signupRefusal } from '@/server/signupCredits';

export const GET = async (req: NextRequest) => {
  try {
    const existingUser = await requireUser({ allowSuspended: true });
    const [signupCreditsRefused, level] = await Promise.all([
      signupRefusal(existingUser.id),
      planLevelOf(existingUser.id),
    ]);

    return NextResponse.json(
      new ApiResponse(
        200,
        { ...existingUser, signupCreditsRefused, level },
        'User fetched successfully',
      ),
      { status: 200 },
    );
  } catch (err) {
    return apiErrorResponse(err);
  }
};
