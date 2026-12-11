import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { GEN_STATUS } from '@prisma/client';
import { db } from '@/db';
import { GET } from '@/app/api/me/analytics/route';
import { EDIT_MODEL, PHOTO_MODEL } from '@/config/models';
import { chargeGeneration } from '@/server/credits';
import { CANCELLED_REASON } from '@/server/generations/results';
import {
  createGeneration,
  createUser,
  resetDb,
} from '../../../../../test/factories';

const { requireUser } = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser }));
// after() only works inside a real request.
vi.mock('next/server', async (load) => ({
  ...(await load<typeof import('next/server')>()),
  after: vi.fn(),
}));

beforeEach(resetDb);

describe('GET /api/me/analytics', () => {
  it("does not count the user's own cancels as failures", async () => {
    const user = await createUser();
    requireUser.mockResolvedValue(user);
    const settle = async (status: GEN_STATUS, error: string | null) =>
      db.thumbnail.update({
        where: { id: (await createGeneration(user.id)).id },
        data: { status, error },
      });
    await settle('COMPLETED', null);
    await settle('FAILED', CANCELLED_REASON);
    await settle('FAILED', null);

    const res = await GET(
      new NextRequest('http://localhost/api/me/analytics?range=7d'),
    );
    const { totals, series } = (await res.json()).data;

    expect(totals).toMatchObject({
      generations: 3,
      completed: 1,
      failed: 1,
      cancelled: 1,
      pending: 0,
      successRate: 0.5,
    });
    expect(series.at(-1).failed).toBe(1);
  });

  it('tells photo designs from edits by what they were charged', async () => {
    const user = await createUser({ credits: 10 });
    requireUser.mockResolvedValue(user);
    for (const model of [PHOTO_MODEL, EDIT_MODEL]) {
      const gen = await createGeneration(user.id, {
        endpoint: model.endpointId,
      });
      await chargeGeneration(user.id, gen.id, model.creditsPerImage);
    }

    const res = await GET(
      new NextRequest('http://localhost/api/me/analytics?range=7d'),
    );
    const { totals, byTier } = (await res.json()).data;

    expect(totals.creditsSpent).toBe(5);
    expect(
      Object.fromEntries(
        byTier.map((t: { key: string; credits: number }) => [t.key, t.credits]),
      ),
    ).toEqual({ PHOTO: 3, EDIT: 2 });
  });
});
