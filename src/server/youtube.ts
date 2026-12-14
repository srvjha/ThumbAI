import 'server-only';

/**
 * The public facts about a YouTube video: its title, its channel and the
 * stills YouTube takes from it. What happens in the video comes from
 * videoBrief.ts; transcripts aren't read here because YouTube refuses them
 * to servers (0 of 5 from Vercel, 2026-12-11).
 */

const TIMEOUT_MS = 8_000;

export interface VideoFacts {
  title: string;
  channel: string;
  /** Stills from the video itself, largest size first available. */
  frames: string[];
}

/** The video can't be read; the message is written for the user. */
export class VideoReadError extends Error {}

export const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

const decode = (html: string) =>
  html
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** The title on the public watch page, or null when the page shows none. */
const readPageTitle = async (id: string) => {
  const html = await fetch(watchUrl(id), {
    headers: { 'Accept-Language': 'en' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
    .then((res) => (res.ok ? res.text() : ''))
    .catch(() => '');
  const title = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1];
  if (!title) return null;
  const channel = html.match(/<link itemprop="name" content="([^"]+)"/)?.[1];
  return { title: decode(title), channel: decode(channel ?? '') };
};

const readTitle = async (id: string) => {
  const res = await fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(id))}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  ).catch(() => {
    throw new VideoReadError('YouTube didn’t answer.');
  });
  if (res.status === 401 || res.status === 403) {
    // Public videos with embedding turned off are refused here too.
    const page = await readPageTitle(id);
    if (page) return page;
    throw new VideoReadError('That video is private or can’t be shared.');
  }
  if (!res.ok) throw new VideoReadError('I couldn’t find that video.');
  const data = (await res.json()) as { title?: string; author_name?: string };
  return { title: data.title ?? '', channel: data.author_name ?? '' };
};

const exists = (url: string) =>
  fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) })
    .then((res) => res.ok)
    .catch(() => false);

const readFrames = async (id: string): Promise<string[]> => {
  const frames = await Promise.all(
    [1, 2, 3].map(async (n) => {
      for (const size of ['maxres', 'hq']) {
        const url = `https://i.ytimg.com/vi/${id}/${size}${n}.jpg`;
        if (await exists(url)) return url;
      }
      return null;
    }),
  );
  return frames.filter((url) => url !== null);
};

export const readVideoFacts = async (id: string): Promise<VideoFacts> => {
  const [title, frames] = await Promise.all([readTitle(id), readFrames(id)]);
  return { ...title, frames };
};
