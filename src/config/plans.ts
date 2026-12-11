/**
 * Server-side plan catalogue — the single source of truth for what a plan
 * costs and how many credits it grants.
 *
 * Price and credits must never come from the request body: a client that can
 * name its own amount can buy 20 credits for one cent.
 */
/** What quality an account's images are made at; see LEVEL_QUALITY. */
export type PlanLevel = 'free' | 'standard' | 'premium';

export interface Plan {
  id: string;
  level: PlanLevel;
  name: string;
  /** Credits granted once payment is confirmed. */
  credits: number;
  /** Price in US cents. Also the amount recorded on the order. */
  priceCents: number;
  /** One line on who the plan is for. */
  tagline: string;
  features: string[];
}

export const PLANS: Record<string, Plan> = {
  'creator-pro': {
    id: 'creator-pro',
    level: 'standard',
    name: 'Creator Pro',
    credits: 25,
    priceCents: 799,
    tagline: 'For a steady upload schedule.',
    features: [
      'Sharp 2K images from Nano Banana 3',
      'Put your own face in, with your likeness kept',
      'Edit by chatting, also in 2K; every version is kept',
      '1-credit drafts for trying ideas',
    ],
  },
  'business-elite': {
    id: 'business-elite',
    level: 'premium',
    name: 'Business Elite',
    credits: 60,
    priceCents: 1499,
    tagline: 'For teams and channels shipping daily.',
    features: [
      'Everything in Creator Pro',
      'Our most detailed mode, for busy designs, faces and text',
      '4K images at no extra credits',
      'Lowest price per credit',
    ],
  },
};

/**
 * Not part of PLANS: everything in that record is purchasable, and a plan
 * priced at zero must never reach checkout.
 */
export const FREE_PLAN: Plan = {
  id: 'free',
  level: 'free',
  name: 'Free',
  // One thumbnail: FREE_THUMBNAIL_CREDITS is the price at this level.
  credits: 1,
  priceCents: 0,
  tagline: 'One thumbnail, to judge the output yourself.',
  features: [
    'One thumbnail, no card required',
    'Made with Nano Banana 3 in 1K, enough for YouTube',
    'From a prompt, your photo or a blog URL',
    'YouTube (16:9) or Shorts (9:16)',
  ],
};

/** Prices are set in US dollars; Dodo localises them at checkout. */
export const PLAN_CURRENCY = 'USD';

/**
 * Set as metadata on every checkout ThumbAI creates, so the webhook can skip
 * payments made on the same Dodo business by anything else.
 */
export const PAYMENT_APP_TAG = { app: 'thumbai' } as const;

const LEVELS: PlanLevel[] = ['free', 'standard', 'premium'];

/**
 * The level of the best pack the user has paid for and not had refunded.
 * Packs are one-time, so buying a smaller one later takes nothing away.
 * A paid order for a plan no longer sold counts as standard.
 */
export const levelOf = (paidProductIds: string[]): PlanLevel =>
  paidProductIds
    .map((id) => PLANS[id]?.level ?? 'standard')
    .reduce<PlanLevel>(
      (best, level) =>
        LEVELS.indexOf(level) > LEVELS.indexOf(best) ? level : best,
      'free',
    );

/** The plan name shown for a level, e.g. "Creator Pro". */
export const levelName = (level: PlanLevel): string =>
  [FREE_PLAN, ...Object.values(PLANS)].find((p) => p.level === level)?.name ??
  level;

export const getPlan = (planId: unknown): Plan | null => {
  if (typeof planId !== 'string') return null;
  return PLANS[planId] ?? null;
};

/**
 * Formats minor units of a currency: 299 USD → "$2.99", 0 → "$0".
 * Whole amounts drop their decimals so "$0" and "$5" read cleanly.
 */
export const formatMoney = (
  minor: number,
  currency: string = PLAN_CURRENCY,
): string => {
  const major = minor / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(major) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(major);
};

/**
 * What a credit actually buys. Costs come from the model registry, and are
 * repeated here as display copy so the pricing page can explain that "8
 * credits" is not the same as "8 thumbnails" once tiers exist.
 */
/** A credit amount in words, for labels: "1 credit", "3 credits". */
export const formatCredits = (credits: number): string =>
  `${credits} ${credits === 1 ? 'credit' : 'credits'}`;

export const CREDIT_COSTS = [
  { label: 'Free thumbnail', credits: 1 },
  { label: 'Draft thumbnail', credits: 1 },
  { label: 'Quality thumbnail', credits: 3 },
  { label: 'Thumbnail from your photo', credits: 3 },
  { label: 'Edit an existing image', credits: 2 },
] as const;
