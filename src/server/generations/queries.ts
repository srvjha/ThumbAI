import 'server-only';
import type { CREDIT_TX_TYPE, Prisma } from '@prisma/client';
import { creditsPerImageForEndpoint } from '@/config/models';
import { isCancelled } from '@/server/generations/results';
import type { GenerationItem } from '@/components/dashboard/types';

export const generationSelect = {
  id: true,
  user_prompt: true,
  image_url: true,
  status: true,
  error: true,
  model_used: true,
  model_tier: true,
  aspect_ratio: true,
  num_of_images: true,
  createdAt: true,
} satisfies Prisma.ThumbnailSelect;

type SelectedGeneration = Prisma.ThumbnailGetPayload<{
  select: typeof generationSelect;
}>;

export const toGenerationItem = (row: SelectedGeneration): GenerationItem => ({
  id: row.id,
  prompt: row.user_prompt,
  image_url: row.image_url,
  status: isCancelled(row) ? 'CANCELLED' : row.status,
  model_used: row.model_used,
  model_tier: row.model_tier,
  aspect_ratio: row.aspect_ratio,
  num_of_images: row.num_of_images,
  createdAt: row.createdAt.toISOString(),
});

type CostFields = {
  num_of_images: number | null;
  model_endpoint: string | null;
};

/**
 * List price of a generation from before the credit ledger. Matches how
 * failed ones are refunded.
 */
export const estimateCredits = (row: CostFields): number =>
  (row.num_of_images ?? 1) * creditsPerImageForEndpoint(row.model_endpoint);

/** What a generation was charged, before any refund. */
export const creditsCharged = (
  row: CostFields & {
    CreditTransaction: { type: CREDIT_TX_TYPE; amount: number }[];
  },
): number => {
  const charge = row.CreditTransaction.find(
    (t) => t.type === 'GENERATION_CHARGE',
  );
  return charge ? -charge.amount : estimateCredits(row);
};
