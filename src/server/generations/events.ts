import 'server-only';
import type { GEN_EVENT, Prisma } from '@prisma/client';
import { db } from '@/db';

/**
 * Appends a step to a generation's log. Best-effort by design: the log is
 * for admins reading after the fact, so a failed write is reported and
 * swallowed rather than failing the generation it describes.
 */
export const logGenerationEvent = async (
  thumbnailId: string,
  type: GEN_EVENT,
  detail?: Prisma.InputJsonObject,
) => {
  try {
    await db.generationEvent.create({
      data: { thumbnail_id: thumbnailId, type, detail },
    });
  } catch (err) {
    console.error('[generation-log] event not recorded', { type, err });
  }
};

/** Fal's errors say only "Unprocessable Entity"; the reason is in the body. */
const falReason = (err: Error): string => {
  const detail = (err as { body?: { detail?: unknown } }).body?.detail;
  if (typeof detail === 'string') return `: ${detail}`;
  if (!Array.isArray(detail)) return '';
  const reasons = detail.map((d) => d?.msg).filter(Boolean);
  return reasons.length > 0 ? `: ${reasons.join('; ')}` : '';
};

/** An error as a short string fit for the log. */
export const describeError = (err: unknown) =>
  (err instanceof Error
    ? err.message + falReason(err)
    : typeof err === 'string'
      ? err
      : JSON.stringify(err ?? 'unknown')
  ).slice(0, 500);
