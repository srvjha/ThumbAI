/** How much of what is typed next to a link is used. */
export const MAX_VIDEO_NOTE_CHARS = 1_500;

/** The longest script that can stand in for a video. */
export const MAX_SCRIPT_CHARS = 40_000;

const ID = /^[\w-]{11}$/;

const HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/** The video id in a YouTube link, or null when it isn't one. */
export const youtubeId = (link: string): string | null => {
  let url: URL;
  try {
    const trimmed = link.trim();
    url = new URL(/^https?:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  const [first, second] = url.pathname.split('/').filter(Boolean);
  const id =
    url.hostname === 'youtu.be'
      ? first
      : !HOSTS.has(url.hostname)
        ? null
        : first === 'watch'
          ? url.searchParams.get('v')
          : ['shorts', 'live', 'embed'].includes(first)
            ? second
            : null;
  return id && ID.test(id) ? id : null;
};

/** The first YouTube link in a message, with whatever was typed around it. */
export const findYoutubeLink = (
  text: string,
): { id: string; note: string } | null => {
  for (const word of text.split(/\s+/)) {
    const id = youtubeId(word);
    if (id) return { id, note: text.replace(word, ' ').trim() };
  }
  return null;
};
