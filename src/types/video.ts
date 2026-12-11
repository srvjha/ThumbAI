/** One way to sell the video: the words on the thumbnail and the picture. */
export interface VideoIdea {
  hook: string;
  concept: string;
}

/** What POST /api/video answers with. */
export interface VideoBrief {
  title: string;
  channel: string;
  frames: string[];
  summary: string;
  ideas: VideoIdea[];
  /** Why there are no ideas yet; the user is then asked for their script. */
  problem: string | null;
}
