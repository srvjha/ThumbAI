import { beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { db } from '@/db';
import {
  ADMIN_PAGE_SIZE,
  adjustCredits,
  getGenerationDetail,
  getUserDetail,
  listGenerations,
  listUsers,
  parseGenerationParams,
  parseUserListParams,
  resetFlags,
  setSuspended,
} from '@/server/admin';
import { CANCELLED_REASON } from '@/server/generations/results';
import {
  createGeneration,
  createUser,
  creditsOf,
  expectLedgerBalanced,
  resetDb,
} from '../../test/factories';

beforeEach(resetDb);

const list = (query = '') =>
  listUsers(parseUserListParams(new URLSearchParams(query)));

describe('parseUserListParams', () => {
  it('falls back to safe defaults for junk', () => {
    expect(
      parseUserListParams(
        new URLSearchParams('sort=toString&order=sideways&page=-3&role=GOD'),
      ),
    ).toEqual({
      q: undefined,
      role: undefined,
      plan: undefined,
      status: undefined,
      sort: 'createdAt',
      order: 'desc',
      page: 1,
    });
  });
});

describe('listUsers', () => {
  it('pages through users and reports whole-table stats', async () => {
    const users = [];
    for (let i = 0; i < ADMIN_PAGE_SIZE + 5; i += 1) {
      users.push(await createUser({ credits: 1 }));
    }
    await createGeneration(users[0].id);

    const first = await list();
    const second = await list('page=2');

    expect(first.users).toHaveLength(ADMIN_PAGE_SIZE);
    expect(second.users).toHaveLength(5);
    expect(first.total).toBe(ADMIN_PAGE_SIZE + 5);
    expect(first.stats).toEqual({
      users: ADMIN_PAGE_SIZE + 5,
      thumbnails: 1,
      credits: ADMIN_PAGE_SIZE + 5,
    });
    const ids = new Set([...first.users, ...second.users].map((u) => u.id));
    expect(ids.size).toBe(ADMIN_PAGE_SIZE + 5);
  });

  it('searches, filters and sorts on the server', async () => {
    const rich = await createUser({ credits: 50 });
    const busy = await createUser({ credits: 1 });
    await createGeneration(busy.id);
    await createGeneration(busy.id);
    await db.user.update({ where: { id: rich.id }, data: { plan: 'PAID' } });

    expect((await list('plan=PAID')).users.map((u) => u.id)).toEqual([rich.id]);
    expect(
      (await list(`q=${rich.email.slice(0, 8).toUpperCase()}`)).total,
    ).toBe(1);
    expect((await list('sort=credits&order=desc')).users[0].id).toBe(rich.id);
    const byThumbs = await list('sort=thumbnails&order=desc');
    expect(byThumbs.users[0]).toMatchObject({ id: busy.id, thumbnailCount: 2 });
  });

  it('leaves out deleted users', async () => {
    const user = await createUser();
    await db.user.update({
      where: { id: user.id },
      data: { deleted_at: new Date() },
    });

    expect((await list()).total).toBe(0);
  });
});

/** One generation per way a generation can end, keyed by that outcome. */
const createOutcomes = async (userId: string) => {
  const make = async (data: Prisma.ThumbnailUpdateInput) =>
    (
      await db.thumbnail.update({
        where: { id: (await createGeneration(userId)).id },
        data,
      })
    ).id;
  return {
    done: await make({ status: 'COMPLETED' }),
    cancelled: await make({ status: 'FAILED', error: CANCELLED_REASON }),
    failed: await make({ status: 'FAILED', error: 'Provider error' }),
    failedSilently: await make({ status: 'FAILED', error: null }),
    open: await make({ status: 'PENDING' }),
  };
};

describe('listGenerations', () => {
  const generations = (query = '') =>
    listGenerations(parseGenerationParams(new URLSearchParams(query)));
  const ids = async (query: string) =>
    (await generations(query)).generations.map((g) => g.id).sort();

  it('counts cancels apart from failures, with or without an error', async () => {
    await createOutcomes((await createUser()).id);

    const all = await generations();

    expect(all.total).toBe(5);
    expect(all.byStatus).toEqual({
      COMPLETED: 1,
      FAILED: 2,
      CANCELLED: 1,
      PENDING: 1,
      IN_PROGRESS: 0,
    });
  });

  it('filters by cancelled and failed, also alongside a search', async () => {
    const user = await createUser();
    const made = await createOutcomes(user.id);
    await createOutcomes((await createUser()).id);
    const failed = [made.failed, made.failedSilently].sort();

    expect(await ids(`status=CANCELLED&q=${user.id}`)).toEqual([
      made.cancelled,
    ]);
    expect(await ids(`status=FAILED&q=${user.id}`)).toEqual(failed);
    expect((await generations('status=CANCELLED')).total).toBe(2);
    expect((await generations('status=FAILED')).byStatus).toMatchObject({
      FAILED: 4,
      CANCELLED: 0,
    });
  });

  it('reports a cancel as its own status, without an error', async () => {
    const made = await createOutcomes((await createUser()).id);

    const [cancelled] = (await generations('status=CANCELLED')).generations;

    expect(cancelled).toMatchObject({ status: 'CANCELLED', error: null });
    expect(await getGenerationDetail(made.cancelled)).toMatchObject({
      status: 'CANCELLED',
      error: null,
    });
    expect(await getGenerationDetail(made.failed)).toMatchObject({
      status: 'FAILED',
      error: 'Provider error',
    });
  });
});

describe('getUserDetail', () => {
  it('counts cancels apart from failures', async () => {
    const user = await createUser();
    const made = await createOutcomes(user.id);

    const detail = await getUserDetail(user.id);

    expect(detail.stats).toMatchObject({
      completed: 1,
      failed: 2,
      cancelled: 1,
      open: 1,
    });
    expect(
      detail.thumbnails.find((t) => t.id === made.cancelled),
    ).toMatchObject({ status: 'CANCELLED', error: null });
  });

  it('previews what the user typed for each generation', async () => {
    const user = await createUser();
    const gen = await createGeneration(user.id);
    await db.thumbnail.update({
      where: { id: gen.id },
      data: { user_prompt: ` ${'a'.repeat(300)}` },
    });

    const detail = await getUserDetail(user.id);

    expect(detail.thumbnails[0].prompt).toBe('a'.repeat(240));
  });

  it('includes the credit history', async () => {
    const user = await createUser({ credits: 4 });

    const detail = await getUserDetail(user.id);

    expect(detail.creditHistory).toEqual([
      expect.objectContaining({ type: 'OPENING_BALANCE', amount: 4 }),
    ]);
  });

  it('404s for an unknown id', async () => {
    await expect(getUserDetail('missing')).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

const makeAdmin = async () => {
  const user = await createUser();
  return db.user.update({
    where: { id: user.id },
    data: { role: 'ADMIN', email: 'admin@example.test' },
  });
};

describe('adjustCredits', () => {
  let admin: { id: string; email: string };
  beforeEach(async () => {
    admin = await makeAdmin();
  });

  it('adds and removes credits through the ledger, noting who and why', async () => {
    const user = await createUser({ credits: 2 });

    await adjustCredits({
      userId: user.id,
      amount: 10,
      reason: 'Support goodwill',
      admin,
    });
    const result = await adjustCredits({
      userId: user.id,
      amount: -5,
      reason: 'Correction',
      admin,
    });

    expect(result.credits).toBe(7);
    expect(await creditsOf(user.id)).toBe(7);
    const notes = await db.creditTransaction.findMany({
      where: { user_id: user.id, type: 'ADMIN_ADJUSTMENT' },
      orderBy: { createdAt: 'asc' },
    });
    expect(notes.map((n) => n.note)).toEqual([
      'Support goodwill (by admin@example.test)',
      'Correction (by admin@example.test)',
    ]);
    await expectLedgerBalanced(user.id);
    expect(
      await db.adminAction.count({
        where: { target_user_id: user.id, action: 'ADJUST_CREDITS' },
      }),
    ).toBe(2);
  });

  it('refuses to take the balance below zero', async () => {
    const user = await createUser({ credits: 2 });

    await expect(
      adjustCredits({ userId: user.id, amount: -3, reason: 'x', admin }),
    ).rejects.toMatchObject({ statusCode: 402 });
    expect(await creditsOf(user.id)).toBe(2);
  });

  it.each([
    [0, 'reason'],
    [1.5, 'reason'],
    ['5', 'reason'],
    [100_001, 'reason'],
    [5, '  '],
    [5, undefined],
  ])('rejects amount %s with reason %s', async (amount, reason) => {
    const user = await createUser();
    await expect(
      adjustCredits({ userId: user.id, amount, reason, admin }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('refuses a deleted user', async () => {
    const user = await createUser();
    await db.user.update({
      where: { id: user.id },
      data: { deleted_at: new Date() },
    });

    await expect(
      adjustCredits({ userId: user.id, amount: 5, reason: 'x', admin }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('setSuspended', () => {
  it('suspends and restores, logging both', async () => {
    const admin = await makeAdmin();
    const user = await createUser();

    await setSuspended({
      userId: user.id,
      suspended: true,
      reason: 'Abuse',
      admin,
    });
    expect((await list('status=suspended')).users.map((u) => u.id)).toEqual([
      user.id,
    ]);
    await expect(
      setSuspended({ userId: user.id, suspended: true, reason: 'x', admin }),
    ).rejects.toMatchObject({ statusCode: 409 });

    await setSuspended({
      userId: user.id,
      suspended: false,
      reason: null,
      admin,
    });
    const actions = await db.adminAction.findMany({
      where: { target_user_id: user.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual(['SUSPEND', 'UNSUSPEND']);
  });

  it('needs a reason and never suspends an admin', async () => {
    const admin = await makeAdmin();
    const user = await createUser();
    await expect(
      setSuspended({ userId: user.id, suspended: true, reason: ' ', admin }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      setSuspended({ userId: admin.id, suspended: true, reason: 'x', admin }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('resetFlags', () => {
  it('resolves open flags and keeps them on record', async () => {
    const admin = await makeAdmin();
    const user = await createUser();
    await db.promptFlag.createMany({
      data: [
        {
          user_id: user.id,
          source: 'INJECTION',
          categories: ['prompt_injection'],
          severity: 'MEDIUM',
        },
        {
          user_id: user.id,
          source: 'MODERATION',
          categories: ['sexual'],
          severity: 'HIGH',
          score: 0.97,
        },
      ],
    });
    expect((await list('status=flagged')).users[0]).toMatchObject({
      openFlags: 2,
      flagSeverity: 'HIGH',
    });

    expect(await resetFlags({ userId: user.id, admin })).toEqual({
      resolved: 2,
    });
    expect((await list('status=flagged')).total).toBe(0);
    expect((await getUserDetail(user.id)).flags).toHaveLength(2);
  });
});

describe('getGenerationDetail', () => {
  it('returns the log and the prompts', async () => {
    const user = await createUser();
    const gen = await db.thumbnail.update({
      where: { id: (await createGeneration(user.id)).id },
      data: { user_prompt: 'secret words', enhanced_ai_prompt: 'more words' },
    });
    await db.generationEvent.create({
      data: { thumbnail_id: gen.id, type: 'CREATED' },
    });

    const detail = await getGenerationDetail(gen.id);

    expect(detail.events.map((e) => e.type)).toEqual(['CREATED']);
    expect(detail.userPrompt).toBe('secret words');
    expect(detail.enhancedPrompt).toBe('more words');
  });
});
