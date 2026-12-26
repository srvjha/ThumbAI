import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db';
import {
  EDIT_MODEL,
  FACE_MODEL,
  PHOTO_MODEL,
  getTextToImageModel,
} from '@/config/models';
import { submitEdit, submitGeneration } from '@/server/generations/submit';
import { FREE_PLAN } from '@/config/plans';
import { EDIT_SYSTEM_PROMPT } from '@/server/prompts/imageRules';
import {
  createOrder,
  createUser,
  creditsOf,
  expectLedgerBalanced,
  resetDb,
} from '../../../test/factories';

const { env, submit, thumbnailPrompt, chatPrompt } = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_FAL_WEBHOOK_URL: 'https://thumbai.test' },
  submit: vi.fn(),
  thumbnailPrompt: vi.fn(),
  chatPrompt: vi.fn(),
}));

vi.mock('@/config/env', () => ({ env }));
vi.mock('@fal-ai/client', () => ({ fal: { queue: { submit } } }));
vi.mock('@/server/prompts/thumbnailPrompt', () => ({
  generateThumbnailPrompt: thumbnailPrompt,
}));
vi.mock('@/server/prompts/chatPrompt', () => ({
  generateChatPrompt: chatPrompt,
}));

const validPrompt = { valid_prompt: true, response: 'a crisp thumbnail' };
const draftCost = getTextToImageModel('draft').creditsPerImage;

/** A paid order, which is what sets the account's quality level. */
const buy = async (userId: string, productId: string) =>
  db.order.update({
    where: { id: (await createOrder(userId)).id },
    data: { productId, status: 'paid' },
  });

beforeEach(async () => {
  await resetDb();
  submit.mockReset().mockResolvedValue({ request_id: 'req_1' });
  thumbnailPrompt.mockReset().mockResolvedValue(validPrompt);
  chatPrompt.mockReset().mockResolvedValue(validPrompt);
});

describe('submitGeneration', () => {
  it('charges, queues and records a generation', async () => {
    const user = await createUser({ credits: 5 });
    await buy(user.id, 'creator-pro');

    const result = await submitGeneration(user, {
      prompt: 'a cat',
      workflow: 'TEXT_TO_IMAGE',
    });

    expect(result).toMatchObject({
      kind: 'submitted',
      requestId: 'req_1',
      reply: null,
      archetype: null,
      modelName: getTextToImageModel('draft').modelName,
    });
    if (result.kind !== 'submitted') throw new Error('unreachable');
    expect(await creditsOf(user.id)).toBe(5 - draftCost);
    const gen = await db.thumbnail.findUniqueOrThrow({
      where: { request_id: 'req_1' },
      include: { CreditTransaction: true },
    });
    expect(gen).toMatchObject({
      user_id: user.id,
      model_used: 'TEXT_TO_IMAGE',
    });
    expect(gen.CreditTransaction).toMatchObject([
      { type: 'GENERATION_CHARGE', amount: -draftCost },
    ]);
    await expectLedgerBalanced(user.id);
  });

  it("returns the writer's reply and the design's label", async () => {
    const user = await createUser({ credits: 5 });
    thumbnailPrompt.mockResolvedValue({
      ...validPrompt,
      reply: 'I went with a bold red headline.',
      archetypeLabel: 'Coding / dev',
    });

    const result = await submitGeneration(user, {
      prompt: 'build a CDN',
      workflow: 'TEXT_TO_IMAGE',
      tier: 'quality',
    });

    expect(result).toMatchObject({
      kind: 'submitted',
      reply: 'I went with a bold red headline.',
      archetype: 'Coding / dev',
      modelName: 'Nano Banana 3',
    });
  });

  it('rejects an unknown workflow before any paid call', async () => {
    const user = await createUser({ credits: 5 });

    await expect(
      submitGeneration(user, { prompt: 'a cat', workflow: 'NOPE' }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(thumbnailPrompt).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(await creditsOf(user.id)).toBe(5);
  });

  it('refuses a user who cannot pay before running the prompt agent', async () => {
    const user = await createUser({ credits: 0 });

    await expect(
      submitGeneration(user, { prompt: 'a cat', workflow: 'TEXT_TO_IMAGE' }),
    ).rejects.toMatchObject({ statusCode: 402 });

    expect(thumbnailPrompt).not.toHaveBeenCalled();
  });

  it('leaves no generation behind when the atomic charge loses a race', async () => {
    // Passes the early balance check (stale user object), then the charge
    // finds the credits already gone.
    const user = await createUser({ credits: 5 });
    await db.user.update({ where: { id: user.id }, data: { credits: 0 } });

    await expect(
      submitGeneration(user, { prompt: 'a cat' }),
    ).rejects.toMatchObject({ statusCode: 402 });

    expect(submit).not.toHaveBeenCalled();
    expect(await db.thumbnail.count()).toBe(0);
  });

  it('charges nothing when the agent rejects the prompt', async () => {
    const user = await createUser({ credits: 5 });
    thumbnailPrompt.mockResolvedValue({ valid_prompt: false, response: 'no' });

    const result = await submitGeneration(user, { prompt: 'asdf' });

    expect(result.kind).toBe('rejected');
    expect(submit).not.toHaveBeenCalled();
    expect(await creditsOf(user.id)).toBe(5);
  });

  it('refunds when Fal does not accept the job', async () => {
    const user = await createUser({ credits: 5 });
    submit.mockRejectedValue(new Error('fal down'));

    await expect(submitGeneration(user, { prompt: 'a cat' })).rejects.toThrow(
      'fal down',
    );

    expect(await creditsOf(user.id)).toBe(5);
    const gen = await db.thumbnail.findFirstOrThrow({
      include: { CreditTransaction: true },
    });
    expect(gen.status).toBe('FAILED');
    expect(gen.CreditTransaction.map((t) => t.type).sort()).toEqual([
      'GENERATION_CHARGE',
      'GENERATION_REFUND',
    ]);
    await expectLedgerBalanced(user.id);
  });

  it.each(['https://thumbai.test', 'https://thumbai.test/'])(
    'gives Fal a webhook URL that does not redirect (%s)',
    async (base) => {
      env.NEXT_PUBLIC_FAL_WEBHOOK_URL = base;
      const user = await createUser({ credits: 5 });

      await submitGeneration(user, { prompt: 'a cat' });

      expect(submit.mock.calls[0][1].webhookUrl).toBe(
        'https://thumbai.test/api/fal/webhook',
      );
    },
  );

  it.each([
    ['free', null, { resolution: '1K', thinking_level: 'medium' }, 1],
    [
      'standard',
      'creator-pro',
      { resolution: '2K', thinking_level: 'medium' },
      3,
    ],
    [
      'premium',
      'business-elite',
      { resolution: '2K', thinking_level: 'high' },
      3,
    ],
  ])(
    'renders a %s account at its own quality and price',
    async (_level, productId, input, cost) => {
      const user = await createUser({ credits: 5 });
      if (productId) await buy(user.id, productId);

      await submitGeneration(user, { prompt: 'a cat', tier: 'quality' });

      expect(submit.mock.calls[0][1].input).toMatchObject(input);
      expect(await creditsOf(user.id)).toBe(5 - cost);
    },
  );

  it('records the chat turn, so a reopened chat can find the image', async () => {
    const user = await createUser({ credits: 5 });
    const turns = async () =>
      (await db.thumbnail.findMany({ where: { user_id: user.id } })).map(
        (t) => t.turn_id,
      );
    await submitGeneration(user, { prompt: 'a cat', turnId: 'turn-1' });
    expect(await turns()).toEqual(['turn-1']);

    submit.mockResolvedValue({ request_id: 'req_2' });
    await submitGeneration(user, { prompt: 'a cat', turnId: { a: 1 } });
    expect((await turns()).sort()).toEqual([null, 'turn-1'].sort());
  });

  it('gives a free account one thumbnail on the good model, then stops', async () => {
    const user = await createUser({ credits: FREE_PLAN.credits });

    const result = await submitGeneration(user, {
      prompt: 'a cat',
      tier: 'draft',
    });
    expect(result).toMatchObject({ modelName: 'Nano Banana 3' });
    expect(await creditsOf(user.id)).toBe(0);

    thumbnailPrompt.mockClear();
    const spent = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    await expect(
      submitGeneration(spent, { prompt: 'a dog' }),
    ).rejects.toMatchObject({ statusCode: 402 });
    expect(thumbnailPrompt).not.toHaveBeenCalled();
  });

  it('renders 4K for premium only', async () => {
    const standard = await createUser({ credits: 5 });
    await buy(standard.id, 'creator-pro');
    const body = { prompt: 'a cat', tier: 'quality', fourK: true };
    await expect(submitGeneration(standard, body)).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(thumbnailPrompt).not.toHaveBeenCalled();

    const premium = await createUser({ credits: 5 });
    await buy(premium.id, 'business-elite');
    await submitGeneration(premium, body);
    expect(submit.mock.calls[0][1].input).toMatchObject({ resolution: '4K' });
  });

  it('keeps the best pack bought, unless it was refunded', async () => {
    const user = await createUser({ credits: 9 });
    const elite = await buy(user.id, 'business-elite');
    await buy(user.id, 'creator-pro');
    await submitGeneration(user, { prompt: 'a cat', tier: 'quality' });
    expect(submit.mock.calls[0][1].input.thinking_level).toBe('high');

    await db.order.update({
      where: { id: elite.id },
      data: { status: 'refunded' },
    });
    submit.mockResolvedValue({ request_id: 'req_2' });
    await submitGeneration(user, { prompt: 'a cat', tier: 'quality' });
    expect(submit.mock.calls[1][1].input.thinking_level).toBe('medium');
  });

  it('rejects an oversized prompt', async () => {
    const user = await createUser({ credits: 5 });
    await expect(
      submitGeneration(user, { prompt: 'x'.repeat(4001) }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('submitEdit', () => {
  it('rejects reference images that are not https URLs', async () => {
    const user = await createUser({ credits: 5 });
    await expect(
      submitEdit(user, {
        mode: 'chat',
        prompt: 'brighter',
        images_urls: ['file:///etc/passwd'],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(chatPrompt).not.toHaveBeenCalled();
  });

  it('uses the chat prompt for a follow-up edit', async () => {
    const user = await createUser({ credits: 5 });
    chatPrompt.mockResolvedValue({
      ...validPrompt,
      reply: "I'll brighten it.",
      archetypeLabel: 'ignored',
    });

    const result = await submitEdit(user, {
      mode: 'chat',
      prompt: 'brighter',
      images_urls: ['https://fal.media/a.png'],
    });

    expect(result).toMatchObject({
      kind: 'submitted',
      reply: "I'll brighten it.",
      archetype: null,
      modelName: 'Nano Banana 3',
    });
    expect(chatPrompt).toHaveBeenCalledWith('brighter', [
      'https://fal.media/a.png',
    ]);
    expect(thumbnailPrompt).not.toHaveBeenCalled();
    // An edit keeps the picture; the thumbnail design rules would restyle it.
    expect(submit.mock.calls[0][1].input).toMatchObject({
      system_prompt: EDIT_SYSTEM_PROMPT,
      thinking_level: 'minimal',
    });
  });

  it('plans edits that redraw a person, at the edit price', async () => {
    const user = await createUser({ credits: 5 });
    await buy(user.id, 'creator-pro');
    chatPrompt.mockResolvedValue({ ...validPrompt, unlocked: ['person'] });

    const result = await submitEdit(user, {
      mode: 'chat',
      prompt: 'the left arm got cut off, fix it',
      images_urls: ['https://fal.media/a.png'],
    });

    expect(result).toMatchObject({
      creditsCharged: EDIT_MODEL.creditsPerImage,
      modelName: PHOTO_MODEL.modelName,
    });
    expect(submit.mock.calls[0][0]).toBe(PHOTO_MODEL.endpointId);
    expect(submit.mock.calls[0][1].input).toMatchObject({
      system_prompt: EDIT_SYSTEM_PROMPT,
      resolution: '2K',
      thinking_level: 'medium',
    });
    expect(await creditsOf(user.id)).toBe(5 - EDIT_MODEL.creditsPerImage);
  });

  it('keeps text and colour edits on the quick settings', async () => {
    const user = await createUser({ credits: 5 });
    chatPrompt.mockResolvedValue({ ...validPrompt, unlocked: ['text'] });

    await submitEdit(user, {
      mode: 'chat',
      prompt: 'make the headline red',
      images_urls: ['https://fal.media/a.png'],
    });

    expect(submit.mock.calls[0][0]).toBe(EDIT_MODEL.endpointId);
    expect(submit.mock.calls[0][1].input).toMatchObject({
      resolution: '1K',
      thinking_level: 'minimal',
    });
  });

  it('briefs the prompt writer with the attached photos and answers', async () => {
    const user = await createUser({ credits: 5 });
    await buy(user.id, 'creator-pro');
    const photos = ['https://fal.media/me.png', 'https://fal.media/logo.png'];

    await submitEdit(user, {
      mode: 'normal',
      prompt: 'my React course',
      images_urls: photos,
      choices: 'form',
      userChoices: { face: ['keep'] },
    });

    expect(thumbnailPrompt).toHaveBeenCalledWith({
      request: 'my React course',
      kind: 'youtube',
      family: 'gemini',
      answers: { face: ['keep'] },
      referenceImageUrls: photos,
    });
    // A design from photos is planned at 2K and priced like Quality.
    expect(submit.mock.calls[0][0]).toBe(PHOTO_MODEL.endpointId);
    expect(submit.mock.calls[0][1].input).toMatchObject({
      resolution: '2K',
      thinking_level: 'medium',
    });
    expect(await creditsOf(user.id)).toBe(5 - PHOTO_MODEL.creditsPerImage);
  });

  describe('a design with the person from the photo in it', () => {
    const design = async (over: Record<string, unknown> = {}) => {
      const user = await createUser({ credits: 5 });
      await buy(user.id, 'business-elite');
      thumbnailPrompt.mockResolvedValue({
        ...validPrompt,
        features_person: true,
      });
      const result = await submitEdit(user, {
        mode: 'normal',
        prompt: 'my React course, with me in it',
        images_urls: ['https://fal.media/me.png'],
        ...over,
      });
      const [endpoint, { input }] = submit.mock.calls[0];
      return { user, result, endpoint, input };
    };

    it('runs on the model that keeps faces, at the photo price', async () => {
      const { user, result, endpoint, input } = await design();
      expect(endpoint).toBe(FACE_MODEL.endpointId);
      expect(result).toMatchObject({
        modelName: 'Seedream 5.5',
        creditsCharged: PHOTO_MODEL.creditsPerImage,
        seed: null,
      });
      expect(input).toEqual({
        prompt: validPrompt.response,
        image_urls: ['https://fal.media/me.png'],
        image_size: { width: 2560, height: 1440 },
        num_images: 1,
        output_format: 'jpeg',
      });
      expect(await creditsOf(user.id)).toBe(5 - PHOTO_MODEL.creditsPerImage);
    });

    it('renders Shorts covers and 4K at their exact size', async () => {
      const { input } = await design({ aspectRatio: '9:16', fourK: true });
      expect(input.image_size).toEqual({ width: 2160, height: 3840 });
    });

    it('records the PNG it gets when WebP was asked for', async () => {
      const { user, input } = await design({ outputFormat: 'webp' });
      expect(input.output_format).toBe('png');
      const row = await db.thumbnail.findFirstOrThrow({
        where: { user_id: user.id },
      });
      expect(row.content_type).toBe('png');
    });

    it('keeps every photo when there are more than it can take', async () => {
      const { endpoint, input } = await design({
        images_urls: Array.from(
          { length: 11 },
          (_, i) => `https://fal.media/${i}.png`,
        ),
      });
      expect(endpoint).toBe(PHOTO_MODEL.endpointId);
      expect(input.image_urls).toHaveLength(11);
    });
  });
});
