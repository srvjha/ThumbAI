import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db';
import { createVideoBrief } from '@/server/videoBrief';
import {
  createOrder,
  createUser,
  creditsOf,
  resetDb,
} from '../../test/factories';

const { subscribe, parse, guardRequest } = vi.hoisted(() => ({
  subscribe: vi.fn(),
  parse: vi.fn(),
  guardRequest: vi.fn(),
}));

vi.mock('@fal-ai/client', () => ({ fal: { subscribe } }));
vi.mock('@/server/prompts/llm', () => ({
  llmFor: () => ({ chat: { completions: { parse } } }),
}));
vi.mock('@/server/moderation', () => ({ guardRequest }));

const url = 'https://youtu.be/ew-ME0eQoDU';
const notes = 'The host runs every morning for thirty days. '.repeat(4);
const ideas = [1, 2, 3].map((n) => ({
  hook: `HOOK "${n}"`,
  concept: 'Worn shoes at dawn.',
}));

/** YouTube as seen from the server: a title, and stills in one size. */
const youtube = (titleStatus = 200) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const address = String(input);
      if (address.includes('/oembed')) {
        return new Response(
          JSON.stringify({ title: 'I ran daily', author_name: 'Tempo' }),
          { status: titleStatus },
        );
      }
      return new Response(null, { status: address.includes('hq') ? 200 : 404 });
    }),
  );

const sentToWriter = () => parse.mock.calls[0][0].messages[1].content as string;

beforeEach(async () => {
  await resetDb();
  youtube();
  subscribe.mockReset().mockResolvedValue({ data: { output: notes } });
  guardRequest.mockReset().mockResolvedValue([]);
  parse.mockReset().mockResolvedValue({
    choices: [{ message: { parsed: { summary: 'A month of runs.', ideas } } }],
  });
});

describe('createVideoBrief', () => {
  it('watches the video and returns ideas, frames and no charge', async () => {
    const user = await createUser({ credits: 1 });

    const brief = await createVideoBrief(user, { url, note: 'keep it dark' });

    expect(brief).toMatchObject({
      title: 'I ran daily',
      summary: 'A month of runs.',
      problem: null,
    });
    // Quotes would cut the hook short in the image prompt.
    expect(brief.ideas.map((i) => i.hook)).toEqual([
      'HOOK 1',
      'HOOK 2',
      'HOOK 3',
    ]);
    expect(brief.frames).toHaveLength(3);
    expect(brief.frames[0]).toContain('/hq1.jpg');
    expect(subscribe.mock.calls[0][1].input.video_urls).toEqual([
      'https://www.youtube.com/watch?v=ew-ME0eQoDU',
    ]);
    // Gemini refuses the request when thinking is off.
    expect(subscribe.mock.calls[0][1].input.reasoning).toBe(true);
    expect(sentToWriter()).toContain('keep it dark');
    expect(await creditsOf(user.id)).toBe(1);
  });

  it.each([
    ['fails', () => subscribe.mockRejectedValue(new Error('down'))],
    [
      'cannot see it',
      () => subscribe.mockResolvedValue({ data: { output: 'UNAVAILABLE' } }),
    ],
  ])('asks for the script when the model %s', async (_why, arrange) => {
    arrange();
    const user = await createUser({ credits: 1 });

    const brief = await createVideoBrief(user, { url });

    expect(brief.problem).toBeTruthy();
    expect(brief.ideas).toEqual([]);
    expect(brief.title).toBe('I ran daily');
    expect(parse).not.toHaveBeenCalled();
  });

  it('reads the title from the page when embedding is turned off', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) =>
        String(input).includes('/watch?v=') && !String(input).includes('oembed')
          ? new Response(
              '<meta property="og:title" content="Salt &amp; Smoke"><link itemprop="name" content="Tempo">',
            )
          : new Response(null, { status: 401 }),
      ),
    );
    const user = await createUser({ credits: 1 });
    expect(await createVideoBrief(user, { url })).toMatchObject({
      title: 'Salt & Smoke',
      channel: 'Tempo',
      problem: null,
    });
  });

  it('never pays to watch a private video, and works from its script', async () => {
    youtube(403);
    const user = await createUser({ credits: 1 });
    expect((await createVideoBrief(user, { url })).problem).toContain(
      'private',
    );

    const brief = await createVideoBrief(user, { url, script: 'I ran. ' });

    expect(brief.problem).toBeNull();
    expect(brief.ideas).toHaveLength(3);
    expect(sentToWriter()).toContain('Script:\nI ran.');
    expect(guardRequest).toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('lets a free account watch three videos, a paid one more', async () => {
    const free = await createUser({ credits: 1 });
    for (let i = 0; i < 3; i++) await createVideoBrief(free, { url });
    await expect(createVideoBrief(free, { url })).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(subscribe).toHaveBeenCalledTimes(3);

    const paid = await createUser({ credits: 1 });
    const order = await createOrder(paid.id);
    await db.order.update({
      where: { id: order.id },
      data: { status: 'paid' },
    });
    for (let i = 0; i < 4; i++) await createVideoBrief(paid, { url });
    expect(subscribe).toHaveBeenCalledTimes(7);
  });

  it('refuses before any paid call', async () => {
    const broke = await createUser({ credits: 0 });
    await expect(createVideoBrief(broke, { url })).rejects.toMatchObject({
      statusCode: 402,
    });
    const user = await createUser({ credits: 1 });
    await expect(
      createVideoBrief(user, {
        url: 'https://example.com/watch?v=ew-ME0eQoDU',
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(subscribe).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
  });
});
