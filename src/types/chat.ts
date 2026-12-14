import type { StudioMode } from '@/components/studio/modes';

export interface ChatSummary {
  id: string;
  mode: StudioMode;
  title: string;
  updatedAt: string;
}
