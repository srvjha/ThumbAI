/**
 * Image model registry — the single source of truth for which Fal endpoint we
 * call, what it costs, and how app-level options map onto its input schema.
 *
 * The tiers do not share a request shape (gpt-image-2 takes an `image_size`
 * object, the nano-banana family takes `aspect_ratio` + `resolution`), so each
 * definition owns that translation. Swapping a model is then a change here
 * rather than a hunt for endpoint strings across route handlers.
 *
 * Schemas verified against the live queue OpenAPI documents.
 */

import {
  THUMBNAIL_SYSTEM_PROMPT,
  type ModelFamily,
} from '@/server/prompts/imageRules';
import type { PlanLevel } from '@/config/plans';

export type ModelTier = 'draft' | 'quality';

export type AspectRatio = '16:9' | '9:16';

export type OutputFormat = 'jpeg' | 'png' | 'webp';

export interface RenderQuality {
  resolution: '1K' | '2K' | '4K';
  /**
   * How much the model plans before drawing. Costs more and takes longer,
   * and helps with busy layouts, faces and lettering.
   */
  thinking: 'minimal' | 'medium' | 'high';
}

/** What each plan's images are made at. Premium may also ask for 4K. */
export const LEVEL_QUALITY: Record<PlanLevel, RenderQuality> = {
  free: { resolution: '1K', thinking: 'medium' },
  standard: { resolution: '2K', thinking: 'medium' },
  premium: { resolution: '2K', thinking: 'high' },
};

export const renderQuality = (
  level: PlanLevel,
  fourK = false,
): RenderQuality =>
  fourK && level === 'premium'
    ? { ...LEVEL_QUALITY[level], resolution: '4K' }
    : LEVEL_QUALITY[level];

export interface ModelInputOptions {
  prompt: string;
  aspectRatio: AspectRatio;
  numImages: number;
  outputFormat: OutputFormat;
  /** Reference images, for editing endpoints. */
  imageUrls?: string[];
  /**
   * Fixing the seed makes a generation reproducible, which is what lets a
   * prompt change be evaluated against a like-for-like baseline instead of a
   * fresh random draw. Also powers "make a variation".
   */
  seed?: number;
  /**
   * Grounds the render in web search. Worth it when the image contains
   * something that has to be factually right — an architecture diagram, a
   * real product, a logo — and wasteful otherwise.
   */
  enableWebSearch?: boolean;
  /**
   * Gemini system instruction. Defaults to the thumbnail rules; edits pass
   * EDIT_SYSTEM_PROMPT so design rules can't restyle what should stay put.
   */
  systemPrompt?: string;
  /** From the user's plan. Draft has one fixed quality and ignores it. */
  quality: RenderQuality;
}

export interface ModelDefinition {
  endpointId: string;
  label: string;
  /** The model's own name, shown on the generation card in the studio. */
  modelName: string;
  description: string;
  /** Which prompt style the model reads best; see imageRules.ts. */
  family: ModelFamily;
  /** App credits charged per generated image. */
  creditsPerImage: number;
  /** Approximate Fal cost per image at 2K, in USD. For budgeting. */
  usdPerImage: number;
  /**
   * Whether the endpoint accepts a seed. gpt-image-2 does not, so Draft
   * generations cannot be reproduced or re-rolled deterministically.
   */
  supportsSeed: boolean;
  /** Whether the endpoint can ground the render in web search. */
  supportsWebSearch: boolean;
  buildInput: (options: ModelInputOptions) => Record<string, unknown>;
}

/**
 * gpt-image-2 requires concrete sizes to be multiples of 16 with total pixels
 * between 655,360 and 8,294,400. 1280x720 and 720x1280 satisfy that and are
 * exactly 16:9 / 9:16 — they are also YouTube's own thumbnail and Shorts
 * dimensions, so no re-cropping is needed downstream.
 */
const GPT_IMAGE_SIZES: Record<AspectRatio, { width: number; height: number }> =
  {
    '16:9': { width: 1280, height: 720 },
    '9:16': { width: 720, height: 1280 },
  };

const draftModel: ModelDefinition = {
  endpointId: 'openai/gpt-image-2',
  label: 'Draft',
  modelName: 'GPT Image 2',
  description: 'Fast, strong text rendering. Best value per image.',
  family: 'openai',
  creditsPerImage: 1,
  usdPerImage: 0.04,
  supportsSeed: false,
  supportsWebSearch: false,
  buildInput: ({ prompt, aspectRatio, numImages, outputFormat }) => ({
    // gpt-image-2 has no system_prompt field; its rules lead the prompt
    // itself (assembleImagePrompt). It also has no seed or web-search
    // parameter, which is a reason to prefer Quality when reproducibility or
    // factual accuracy matters.
    prompt,
    image_size: GPT_IMAGE_SIZES[aspectRatio],
    // 'high' costs ~4x 'medium'. Text renders cleanly at medium in practice,
    // which is the only part of the difference that survives downscaling.
    quality: 'medium',
    num_images: numImages,
    output_format: outputFormat,
  }),
};

/**
 * Input for the nano-banana-3 endpoints, which share one schema; the edit
 * endpoint adds `image_urls`. `thinking` overrides the plan's level.
 */
const nanoBananaInput =
  (thinking?: RenderQuality['thinking']) =>
  ({
    prompt,
    aspectRatio,
    numImages,
    outputFormat,
    imageUrls,
    seed,
    enableWebSearch,
    systemPrompt = THUMBNAIL_SYSTEM_PROMPT,
    quality,
  }: ModelInputOptions) => ({
    prompt,
    system_prompt: systemPrompt,
    ...(imageUrls ? { image_urls: imageUrls } : {}),
    aspect_ratio: aspectRatio,
    resolution: quality.resolution,
    thinking_level: thinking ?? quality.thinking,
    num_images: numImages,
    output_format: outputFormat,
    enable_web_search: enableWebSearch ?? false,
    ...(seed === undefined ? {} : { seed }),
  });

const qualityModel: ModelDefinition = {
  endpointId: 'google/nano-banana-3',
  label: 'Quality',
  modelName: 'Nano Banana 3',
  description: 'Sharpest typography and face consistency. Slower.',
  family: 'gemini',
  creditsPerImage: 3,
  usdPerImage: 0.095,
  supportsSeed: true,
  supportsWebSearch: true,
  buildInput: nanoBananaInput(),
};

export const TEXT_TO_IMAGE_MODELS: Record<ModelTier, ModelDefinition> = {
  draft: draftModel,
  quality: qualityModel,
};

/**
 * Chat edits that leave people and layout alone (new wording, colours, a
 * different background). Minimal thinking on every plan: it is quick, cheap
 * and enough for changing one thing. Anything that redraws a person goes to PHOTO_MODEL.
 */
export const EDIT_MODEL: ModelDefinition = {
  endpointId: 'google/nano-banana-3/edit',
  label: 'Edit',
  modelName: 'Nano Banana 3',
  description: 'Changes one thing and keeps the rest.',
  family: 'gemini',
  creditsPerImage: 2,
  usdPerImage: 0.065,
  supportsSeed: true,
  supportsWebSearch: true,
  buildInput: nanoBananaInput('minimal'),
};

/**
 * Designs built from photos of things rather than people, and chat edits that
 * redraw a person or the layout. The same endpoint as EDIT_MODEL, but
 * planning the whole image first, which lets "the arm is cut off" be repaired
 * rather than patched. Designs featuring a person use FACE_MODEL.
 */
export const PHOTO_MODEL: ModelDefinition = {
  endpointId: 'google/nano-banana-3/edit',
  label: 'Photo',
  modelName: 'Nano Banana 3',
  description: 'Designs around your photos.',
  family: 'gemini',
  creditsPerImage: 3,
  usdPerImage: 0.105,
  supportsSeed: true,
  supportsWebSearch: true,
  buildInput: nanoBananaInput(),
};

/** Seedream takes pixel sizes; these are exactly 16:9 at each tier. */
const SEEDREAM_LANDSCAPE: Record<
  RenderQuality['resolution'],
  [number, number]
> = { '1K': [1280, 720], '2K': [2560, 1440], '4K': [3840, 2160] };

/**
 * Designs that feature a real person from the user's photo. On the same
 * prompts Nano Banana 3 repaints the face in some renders (slimmer, new hair,
 * new expression) whatever the prompt or thinking level says; Seedream
 * carries it over. It has no seed, web search or system prompt, so designs
 * without a person stay on PHOTO_MODEL.
 */
export const FACE_MODEL: ModelDefinition = {
  endpointId: 'bytedance/seedream/v5.5/edit',
  label: 'Photo',
  modelName: 'Seedream 5.5',
  description: 'Designs around your photo and keeps your real face.',
  // Reads the same narrative prose as Gemini.
  family: 'gemini',
  // The price is charged before the prompt agent says who is in the photo.
  creditsPerImage: PHOTO_MODEL.creditsPerImage,
  usdPerImage: 0.065,
  supportsSeed: false,
  supportsWebSearch: false,
  buildInput: ({
    prompt,
    aspectRatio,
    numImages,
    outputFormat,
    imageUrls,
    quality,
  }) => {
    const [long, short] = SEEDREAM_LANDSCAPE[quality.resolution];
    return {
      prompt,
      image_urls: imageUrls,
      image_size:
        aspectRatio === '16:9'
          ? { width: long, height: short }
          : { width: short, height: long },
      num_images: numImages,
      // It cannot write WebP.
      output_format: outputFormat === 'jpeg' ? 'jpeg' : 'png',
    };
  },
};

/** Beyond this Seedream drops the first images, which show the person. */
export const FACE_MODEL_MAX_IMAGES = 10;

/** Rates of endpoints no longer in use, for the generations that ran on them. */
const RETIRED_ENDPOINT_CREDITS: Record<string, number> = {
  'fal-ai/nano-banana-pro': 3,
  'fal-ai/nano-banana-pro/edit': 3,
  'fal-ai/nano-banana-2/edit': 2,
};

/**
 * Credits per image by endpoint, for generations from before the credit
 * ledger. Anything newer has its real charge there, which is the only way to
 * tell a photo design from a chat edit: they share an endpoint but not a
 * price. Unknown endpoints fall back to the cheapest rate.
 */
export const creditsPerImageForEndpoint = (
  endpointId: string | null | undefined,
): number => {
  if (!endpointId) return 1;
  const model = [
    ...Object.values(TEXT_TO_IMAGE_MODELS),
    EDIT_MODEL,
    PHOTO_MODEL,
    FACE_MODEL,
  ].find((candidate) => candidate.endpointId === endpointId);
  return model?.creditsPerImage ?? RETIRED_ENDPOINT_CREDITS[endpointId] ?? 1;
};

export const DEFAULT_TIER: ModelTier = 'draft';

export const isModelTier = (value: unknown): value is ModelTier =>
  value === 'draft' || value === 'quality';

export const resolveTier = (value: unknown): ModelTier =>
  isModelTier(value) ? value : DEFAULT_TIER;

export const getTextToImageModel = (tier: unknown): ModelDefinition =>
  TEXT_TO_IMAGE_MODELS[resolveTier(tier)];

/**
 * The text-to-image model a request runs on. The one free thumbnail is the
 * product's sample, so it always runs on the good model, never on Draft.
 */
export const textModelFor = (
  tier: unknown,
  level: PlanLevel,
): ModelDefinition =>
  level === 'free' ? qualityModel : getTextToImageModel(tier);

/** A new design at the free level; equals FREE_PLAN.credits. */
export const FREE_THUMBNAIL_CREDITS = 1;

export const creditsPerImageFor = (
  model: ModelDefinition,
  level: PlanLevel,
): number =>
  level === 'free' && model !== EDIT_MODEL
    ? FREE_THUMBNAIL_CREDITS
    : model.creditsPerImage;

export const ASPECT_RATIOS: AspectRatio[] = ['16:9', '9:16'];

export const isAspectRatio = (value: unknown): value is AspectRatio =>
  value === '16:9' || value === '9:16';

export const OUTPUT_FORMATS: OutputFormat[] = ['jpeg', 'png', 'webp'];

export const isOutputFormat = (value: unknown): value is OutputFormat =>
  value === 'jpeg' || value === 'png' || value === 'webp';

export const MAX_IMAGES_PER_REQUEST = 4;

/**
 * Fal accepts any 32-bit unsigned seed, but Thumbnail.seed is a Postgres INT4,
 * whose ceiling is 2^31-1. Seeds above it used to fail the row write after
 * the job was already queued, so about half of all seeded generations
 * errored and were refunded while Fal still ran them.
 */
export const MAX_SEED = 2 ** 31 - 1;

export const isValidSeed = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= MAX_SEED;

/**
 * Chosen here rather than left to the provider, because a seed we did not pick
 * is a seed we cannot record — and an unrecorded seed cannot be reused to make
 * a variation or to re-run an eval.
 */
export const randomSeed = (): number =>
  Math.floor(Math.random() * (MAX_SEED + 1));

/**
 * Model used for prompt authoring (not image generation): the design writer
 * and the chat editor. Vendor-prefixed ids run through Fal's OpenRouter proxy
 * (see server/prompts/llm.ts); bare ids go to OpenAI directly, so
 * PROMPT_MODEL=anthropic/claude-opus-5.5 tries Claude without a code change.
 */
export const PROMPT_MODEL =
  process.env.PROMPT_MODEL ?? process.env.OPENAI_PROMPT_MODEL ?? 'gpt-4.1';

/**
 * Watches a YouTube video and takes notes. It must be a Gemini model: those
 * accept YouTube links. Runs on Fal at about $0.02 per 10 minutes of video.
 */
export const VIDEO_MODEL =
  process.env.VIDEO_MODEL ?? 'google/gemini-3.5-flash-lite';

/**
 * Picks the design archetype from a one-line-per-archetype catalogue: a
 * classification, so a small fast model is enough.
 */
export const CLASSIFIER_MODEL =
  process.env.OPENAI_CLASSIFIER_MODEL ?? 'gpt-4.1-mini';
