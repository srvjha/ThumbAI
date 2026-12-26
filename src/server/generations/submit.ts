import 'server-only';
import { fal } from '@fal-ai/client';
import { GEN_STATUS, MODEL, Prisma, TIER, type User } from '@prisma/client';
import { db } from '@/db';
import { env } from '@/config/env';
import {
  EDIT_MODEL,
  FACE_MODEL,
  FACE_MODEL_MAX_IMAGES,
  PHOTO_MODEL,
  MAX_IMAGES_PER_REQUEST,
  MAX_SEED,
  creditsPerImageFor,
  renderQuality,
  textModelFor,
  isAspectRatio,
  isOutputFormat,
  isValidSeed,
  randomSeed,
  resolveTier,
} from '@/config/models';
import { levelName, type PlanLevel } from '@/config/plans';
import { ArticleFetchError, fetchArticle } from '@/server/articles';
import { chargeGeneration } from '@/server/credits';
import { planLevelOf } from '@/server/planLevel';
import { markGenerationFailed } from '@/server/generations/results';
import { describeError, logGenerationEvent } from '@/server/generations/events';
import { ApiError } from '@/server/errors';
import {
  MAX_URL_CHARS,
  assertCanAfford,
  assertChoicesSize,
  assertImageUrls,
  assertPromptLength,
  parseTurnId,
  parseWorkflow,
} from '@/server/generations/input';
import { generateThumbnailPrompt } from '@/server/prompts/thumbnailPrompt';
import { generateChatPrompt } from '@/server/prompts/chatPrompt';
import { EDIT_SYSTEM_PROMPT, type EditLock } from '@/server/prompts/imageRules';

/**
 * Edits that redraw a person or move things around run on PHOTO_MODEL, which
 * plans the image first; without that, models patch instead of redrawing (a
 * second arm next to the cut-off one).
 */
const REDRAWS: EditLock[] = ['person', 'expression', 'composition'];

export interface FinalPrompt {
  valid_prompt: boolean;
  response: string;
  /** Set by the prompt agent when the image has to be factually right. */
  needs_factual_grounding?: boolean;
  /** The prompt agent's note to the user, shown in the chat. */
  reply?: string;
  /** Human label of the design archetype; new designs only. */
  archetypeLabel?: string;
  /** Chat edits: the aspects the change is allowed to alter. */
  unlocked?: EditLock[];
  /** The lettering chosen for a new design, or null for none. */
  headline?: string | null;
  /** New designs: whether a real person from the photos is in it. */
  features_person?: boolean;
}

/** The model for a new design built from the user's photos. */
const photoDesignModel = (prompt: FinalPrompt, imageCount: number) =>
  prompt.features_person && imageCount <= FACE_MODEL_MAX_IMAGES
    ? FACE_MODEL
    : PHOTO_MODEL;

/**
 * What a submission resolves to. A rejected prompt is not an error: the
 * client shows the agent's explanation in the conversation.
 */
export type SubmitResult =
  | { kind: 'rejected'; prompt: FinalPrompt; message: string }
  | {
      kind: 'submitted';
      requestId: string;
      /** What the client polls: GET /api/me/generations/[generationId]. */
      generationId: string;
      tier?: string;
      creditsCharged: number;
      seed: number | null;
      /** The prompt agent's note to the user, or null. */
      reply: string | null;
      /** Human label of the design archetype; null for edits. */
      archetype: string | null;
      /** The headline set on a new design; null for edits or no text. */
      headline: string | null;
      /** The image model's display name, e.g. "Nano Banana 3". */
      modelName: string;
    };

/** Plenty for a thumbnail, and it bounds what one request can send. */
const MAX_REFERENCE_IMAGES = 14;

/**
 * Resolved rather than concatenated: a trailing slash on the setting made
 * "//api/fal/webhook", which redirects, and Fal's deliveries never arrived.
 */
const webhookUrl = () =>
  new URL('/api/fal/webhook', env.NEXT_PUBLIC_FAL_WEBHOOK_URL).toString();

const rejected = (response: string, message: string): SubmitResult => ({
  kind: 'rejected',
  prompt: { valid_prompt: false, response },
  message,
});

const assertImageCount = (count: unknown): number => {
  if (
    !Number.isInteger(count) ||
    (count as number) < 1 ||
    (count as number) > MAX_IMAGES_PER_REQUEST
  ) {
    throw new ApiError(
      `numImages must be between 1 and ${MAX_IMAGES_PER_REQUEST}`,
      400,
    );
  }
  return count as number;
};

const assertFourKAllowed = (fourK: unknown, level: PlanLevel): void => {
  if (typeof fourK !== 'boolean') {
    throw new ApiError('fourK must be true or false', 400);
  }
  if (fourK && level !== 'premium') {
    throw new ApiError(
      `4K images come with the ${levelName('premium')} pack`,
      403,
    );
  }
};

type GenerationRow = Omit<
  Prisma.ThumbnailUncheckedCreateInput,
  'request_id' | 'user_id' | 'status' | 'image_url'
>;

/**
 * Records the generation, charges for it, then queues it at Fal.
 *
 * The row comes first so the charge has something to belong to: every
 * GENERATION_CHARGE in the ledger points at a generation, and every failure
 * after the charge refunds through that same row, exactly once.
 */
const chargeAndQueue = async (
  userId: string,
  cost: number,
  endpointId: string,
  input: Record<string, unknown>,
  row: GenerationRow,
): Promise<{ requestId: string; generationId: string }> => {
  const thumbnail = await db.thumbnail.create({
    data: {
      ...row,
      user_id: userId,
      status: GEN_STATUS.PENDING,
      image_url: [],
    },
  });
  await logGenerationEvent(thumbnail.id, 'CREATED', {
    workflow: row.model_used ?? null,
    tier: row.model_tier ?? null,
    endpoint: endpointId,
    images: row.num_of_images ?? null,
    aspectRatio: row.aspect_ratio ?? null,
    format: row.content_type ?? null,
    seed: row.seed ?? null,
    resolution: typeof input.resolution === 'string' ? input.resolution : null,
    thinking:
      typeof input.thinking_level === 'string' ? input.thinking_level : null,
    promptChars: row.user_prompt?.length ?? 0,
  });

  try {
    // Charge before submitting so concurrent requests cannot overdraw.
    await chargeGeneration(userId, thumbnail.id, cost);
    await logGenerationEvent(thumbnail.id, 'CHARGED', { credits: cost });
  } catch (err) {
    // Nothing was charged and nothing will run: the row is just noise.
    await db.thumbnail.delete({ where: { id: thumbnail.id } });
    throw err;
  }

  try {
    // Queue rather than block: quality-tier generations routinely outlast a
    // serverless function's timeout. Completion arrives via the Fal webhook.
    const startedAt = Date.now();
    const { request_id } = await fal.queue.submit(endpointId, {
      input,
      webhookUrl: webhookUrl(),
    });

    if (!request_id) {
      throw new ApiError('Image provider did not accept the request', 502);
    }

    await db.thumbnail.update({
      where: { id: thumbnail.id },
      data: { request_id },
    });
    await logGenerationEvent(thumbnail.id, 'SUBMITTED', {
      requestId: request_id,
      submitMs: Date.now() - startedAt,
    });
    return { requestId: request_id, generationId: thumbnail.id };
  } catch (err) {
    await logGenerationEvent(thumbnail.id, 'SUBMIT_FAILED', {
      error: describeError(err),
    });
    // Don't keep the user's money if we never produced an image.
    await markGenerationFailed(
      { id: thumbnail.id },
      `Submit failed: ${describeError(err)}`,
    );
    throw err;
  }
};

/** Text-to-image and blog-cover generations. */
export const submitGeneration = async (
  user: User,
  body: Record<string, any>,
): Promise<SubmitResult> => {
  const {
    prompt,
    blogUrl,
    numImages = 1,
    choices = 'random',
    outputFormat = 'jpeg',
    aspectRatio = '16:9',
    userChoices = '',
    tier,
    seed,
    fourK = false,
  } = body;
  const workflow = parseWorkflow(body.workflow);

  // The blog workflow supplies a URL instead of a prompt: the page is read
  // here and authored once, rather than the client authoring a prompt that
  // this route would then re-author.
  const isBlogWorkflow =
    workflow === MODEL.URL_TO_IMAGE && typeof blogUrl === 'string';

  // Validate before spending anything: these values reach a paid API.
  if (!isBlogWorkflow && (typeof prompt !== 'string' || !prompt.trim())) {
    throw new ApiError('A prompt is required', 400);
  }
  if (isBlogWorkflow) {
    if (blogUrl.length > MAX_URL_CHARS) {
      throw new ApiError('That URL is too long', 400);
    }
  } else {
    assertPromptLength(prompt);
  }
  assertChoicesSize(userChoices);
  if (!isAspectRatio(aspectRatio)) {
    throw new ApiError('Unsupported aspect ratio', 400);
  }
  if (!isOutputFormat(outputFormat)) {
    throw new ApiError('Unsupported output format', 400);
  }
  assertImageCount(numImages);
  if (seed !== undefined && !isValidSeed(seed)) {
    throw new ApiError(
      `seed must be an integer between 0 and ${MAX_SEED}`,
      400,
    );
  }

  const level = await planLevelOf(user.id);
  assertFourKAllowed(fourK, level);
  const quality = renderQuality(level, fourK);
  const model = textModelFor(tier, level);
  const resolvedTier = level === 'free' ? 'quality' : resolveTier(tier);

  // Only pick a seed where the endpoint honours one, so a recorded seed
  // always reflects what was actually sent.
  const usedSeed = model.supportsSeed ? (seed ?? randomSeed()) : undefined;

  // Refuse before the page fetch and the prompt agent, which both run on
  // our account. The atomic charge is still the real guard.
  const cost = numImages * creditsPerImageFor(model, level);
  assertCanAfford(user.credits, cost);

  // What the prompt agent is briefed with, and what we record as the user's
  // own input. They differ for the blog workflow.
  let brief: string = prompt;
  let recordedPrompt: string = prompt;

  if (isBlogWorkflow) {
    let article;
    try {
      article = await fetchArticle(blogUrl);
    } catch (err) {
      // Nothing charged yet. Reported in the same shape as an invalid
      // prompt so the client's existing error path handles it.
      return rejected(
        err instanceof ArticleFetchError
          ? err.message
          : 'Could not read that URL.',
        'could not read that url',
      );
    }

    if (article.text.length < 200 && article.headings.length === 0) {
      return rejected(
        'That page has no readable article text.',
        'no readable article text',
      );
    }

    brief = [
      `URL: ${article.url}`,
      `Title: ${article.title || '(none found)'}`,
      `Meta description: ${article.description || '(none found)'}`,
      'Headings:',
      article.headings.map((h) => `- ${h}`).join('\n') || '(none found)',
      '',
      'Article text:',
      article.text,
    ].join('\n');

    recordedPrompt = blogUrl;
  }

  const finalPrompt: FinalPrompt = await generateThumbnailPrompt({
    request: brief,
    kind: isBlogWorkflow ? 'blog' : 'youtube',
    family: model.family,
    answers: choices === 'random' ? undefined : userChoices,
  });

  if (!finalPrompt.valid_prompt) {
    // Nothing was charged — the prompt never reached the image model.
    return {
      kind: 'rejected',
      prompt: finalPrompt,
      message: 'valid prompt not provided',
    };
  }

  const { requestId, generationId } = await chargeAndQueue(
    user.id,
    cost,
    model.endpointId,
    model.buildInput({
      prompt: finalPrompt.response,
      aspectRatio,
      numImages,
      outputFormat,
      enableWebSearch: finalPrompt.needs_factual_grounding ?? false,
      seed: usedSeed,
      quality,
    }),
    {
      user_prompt: recordedPrompt,
      enhanced_ai_prompt: finalPrompt.response,
      num_of_images: numImages,
      content_type: outputFormat,
      aspect_ratio: aspectRatio,
      model_used: workflow ?? null,
      model_endpoint: model.endpointId,
      model_tier: resolvedTier === 'quality' ? TIER.QUALITY : TIER.DRAFT,
      seed: usedSeed ?? null,
      turn_id: parseTurnId(body.turnId),
    },
  );

  return {
    kind: 'submitted',
    requestId,
    generationId,
    tier: resolvedTier,
    creditsCharged: cost,
    seed: usedSeed ?? null,
    reply: finalPrompt.reply ?? null,
    archetype: finalPrompt.archetypeLabel ?? null,
    headline: finalPrompt.headline ?? null,
    modelName: model.modelName,
  };
};

/** Image-to-image generations and conversational edits of a result. */
export const submitEdit = async (
  user: User,
  body: Record<string, any>,
): Promise<SubmitResult> => {
  const {
    mode,
    prompt,
    numImages = 1,
    outputFormat = 'jpeg',
    images_urls = [],
    aspectRatio = '16:9',
    choices = 'random',
    userChoices,
    seed,
    fourK = false,
  } = body;
  const workflow = parseWorkflow(body.workflow);

  // Validate before spending anything: these values reach a paid API.
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new ApiError('A prompt is required', 400);
  }
  assertPromptLength(prompt);
  assertChoicesSize(userChoices);
  if (!isAspectRatio(aspectRatio)) {
    throw new ApiError('Unsupported aspect ratio', 400);
  }
  if (!isOutputFormat(outputFormat)) {
    throw new ApiError('Unsupported output format', 400);
  }
  if (seed !== undefined && !isValidSeed(seed)) {
    throw new ApiError(
      `seed must be an integer between 0 and ${MAX_SEED}`,
      400,
    );
  }
  if (!Array.isArray(images_urls)) {
    throw new ApiError('images_urls must be an array', 400);
  }
  if (images_urls.length > MAX_REFERENCE_IMAGES) {
    throw new ApiError(
      `At most ${MAX_REFERENCE_IMAGES} reference images are supported`,
      400,
    );
  }
  const imageUrls = assertImageUrls(images_urls);

  // The chat flow historically sent an array here and then read its last
  // element. Normalise once, up front.
  const imageCount = assertImageCount(
    Array.isArray(numImages) ? numImages[numImages.length - 1] : numImages,
  );

  // A chat edit sends the image being edited first, then any references.
  const isChatEdit = mode !== 'normal';

  // Refuse before the prompt agent, which runs on our account. The atomic
  // charge is still the real guard. A chat edit costs the same whichever
  // model it lands on, so the price is known before the agent picks one.
  const level = await planLevelOf(user.id);
  assertFourKAllowed(fourK, level);
  const quality = renderQuality(level, fourK);
  const cost =
    imageCount *
    creditsPerImageFor(isChatEdit ? EDIT_MODEL : PHOTO_MODEL, level);
  assertCanAfford(user.credits, cost);

  const finalPrompt: FinalPrompt = isChatEdit
    ? await generateChatPrompt(prompt, imageUrls)
    : await generateThumbnailPrompt({
        request: prompt,
        kind: 'youtube',
        family: PHOTO_MODEL.family,
        answers: choices === 'random' ? undefined : userChoices,
        referenceImageUrls: imageUrls,
      });

  if (!finalPrompt.valid_prompt) {
    return {
      kind: 'rejected',
      prompt: finalPrompt,
      message: 'valid prompt not provided',
    };
  }

  const enhancedPrompt = finalPrompt.response;
  const model = !isChatEdit
    ? photoDesignModel(finalPrompt, imageUrls.length)
    : finalPrompt.unlocked?.some((lock) => REDRAWS.includes(lock))
      ? PHOTO_MODEL
      : EDIT_MODEL;
  const usedSeed = model.supportsSeed ? (seed ?? randomSeed()) : undefined;
  const input = model.buildInput({
    prompt: enhancedPrompt,
    aspectRatio,
    numImages: imageCount,
    outputFormat,
    imageUrls,
    enableWebSearch: finalPrompt.needs_factual_grounding ?? false,
    seed: usedSeed,
    quality,
    ...(isChatEdit ? { systemPrompt: EDIT_SYSTEM_PROMPT } : {}),
  });

  const { requestId, generationId } = await chargeAndQueue(
    user.id,
    cost,
    model.endpointId,
    input,
    {
      user_prompt: prompt,
      enhanced_ai_prompt: enhancedPrompt,
      num_of_images: imageCount,
      // What the model writes, which may differ from what was asked for.
      content_type: String(input.output_format),
      aspect_ratio: aspectRatio,
      model_used:
        workflow || (mode === 'chat' ? 'TEXT_TO_IMAGE' : 'IMAGE_TO_IMAGE'),
      model_endpoint: model.endpointId,
      seed: usedSeed ?? null,
      turn_id: parseTurnId(body.turnId),
    },
  );

  return {
    kind: 'submitted',
    requestId,
    generationId,
    creditsCharged: cost,
    seed: usedSeed ?? null,
    reply: finalPrompt.reply ?? null,
    archetype: isChatEdit ? null : (finalPrompt.archetypeLabel ?? null),
    headline: isChatEdit ? null : (finalPrompt.headline ?? null),
    modelName: model.modelName,
  };
};
