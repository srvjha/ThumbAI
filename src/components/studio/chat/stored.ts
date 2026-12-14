import type { Attachment, GenerationRequest, Turn } from './types';

/**
 * A chat as it is saved. A photo exists only in this tab until it is
 * uploaded, so it is kept by its URL and left out while it has none.
 */
const storeAttachments = (attachments: Attachment[]): Attachment[] =>
  attachments.flatMap(({ id, url }) =>
    url ? [{ id, url, previewUrl: url }] : [],
  );

const storeRequest = (request: GenerationRequest): GenerationRequest => ({
  ...request,
  attachments: storeAttachments(request.attachments),
});

export const toStored = (turns: Turn[]): Turn[] =>
  turns.map((turn) =>
    turn.role === 'user' || turn.role === 'video'
      ? { ...turn, attachments: storeAttachments(turn.attachments) }
      : { ...turn, request: storeRequest(turn.request) },
  );

/** A saved chat as it should open. Image turns resume by themselves. */
export const fromStored = (turns: Turn[]): Turn[] =>
  turns.map((turn) =>
    // The page that was reading the video is gone, and so is its answer.
    turn.role === 'video' && turn.state === 'reading'
      ? {
          ...turn,
          state: 'choosing',
          brief: {
            title: '',
            channel: '',
            frames: [],
            ...turn.brief,
            summary: '',
            ideas: [],
            problem: 'I was interrupted while going through this video.',
          },
        }
      : turn,
  );

const MAX_TITLE_CHARS = 80;

/** The video's name when there is one, otherwise the first message. */
export const chatTitle = (turns: Turn[]): string => {
  let title = '';
  for (const turn of turns) {
    if (turn.role === 'video' && turn.brief?.title) {
      title = turn.brief.title;
      break;
    }
    if (turn.role === 'user' && !title) title = turn.text;
  }
  title = title.replace(/\s+/g, ' ').trim();
  return title.length > MAX_TITLE_CHARS
    ? `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`
    : title || 'New chat';
};
