import 'server-only';
import { db } from '@/db';
import { levelOf, type PlanLevel } from '@/config/plans';

/** The quality level a user's images are made at, from their paid orders. */
export const planLevelOf = async (userId: string): Promise<PlanLevel> => {
  const orders = await db.order.findMany({
    where: { user_id: userId, status: 'paid' },
    select: { productId: true },
    distinct: ['productId'],
  });
  return levelOf(orders.map((order) => order.productId));
};
