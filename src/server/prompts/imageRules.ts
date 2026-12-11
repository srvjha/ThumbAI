/**
 * The fixed parts of every image prompt, assembled in code rather than left
 * to the prompt-writing LLM.
 *
 * Exact text, keeping a real person's face, and "change only this" are the
 * three things users notice instantly when they go wrong, so they are
 * sentences we own and test, not instructions an LLM might paraphrase away.
 *
 * Two model families read prompts differently:
 * - Gemini (nano-banana*) wants narrative prose with positive phrasing:
 *   describe an empty street rather than say "no cars"
 *   (ai.google.dev/gemini-api/docs/image-generation).
 * - gpt-image wants short labelled segments and handles explicit exclusions
 *   ("no watermark") well (OpenAI cookbook, image-gen prompting guide).
 */

export type ModelFamily = 'gemini' | 'openai';

/**
 * How a person in the user's reference photos is treated.
 * - keep: their real face and their real expression, untouched.
 * - expression: their real face, with the expression the user picked.
 * - none: the photos are context only; nobody is featured.
 */
export type FaceMode = 'keep' | 'expression' | 'none';

/**
 * Sent as Gemini's system_prompt. Its effect is undocumented, so nothing
 * here is load-bearing: the clauses below repeat what must hold.
 */
export const THUMBNAIL_SYSTEM_PROMPT = `You design YouTube thumbnails and blog cover images. They are seen at roughly 160 to 360 pixels wide in a crowded feed, so each image has one clear focal subject, strong brightness contrast between the subject and the background, uncluttered space, and bold, legible lettering when the prompt asks for text. Lettering appears only where the prompt quotes it, spelled exactly as quoted. The bottom-right corner stays free of important detail because the video length is shown there. When reference photos of a person are provided, that person keeps their real face.`;

/** Sent as Gemini's system_prompt for conversational edits. */
export const EDIT_SYSTEM_PROMPT = `You edit an existing image. Apply only the change the prompt asks for and keep everything else identical: the composition and framing, every person's face, features and expression, all existing lettering, the colours, the lighting and the style.`;

/** gpt-image has no system prompt field, so its rules lead the prompt. */
const OPENAI_RULES = `Purpose: a thumbnail or cover image that must read clearly at 160-360 px wide.
Rules: one focal subject; strong brightness contrast between subject and background; uncluttered composition; keep the bottom-right corner free of important detail. No watermark, no signature, no UI chrome, no extra or misspelled text.`;

const ordinal = (index: number) =>
  ['first', 'second', 'third', 'fourth', 'fifth'][index] ?? `${index + 1}th`;

/**
 * Identity clause for reference photos of a person. Wording follows Google's
 * "Ensure the [person's] face and features remain completely unchanged"
 * and OpenAI's "Preserve her exact likeness, expression, hairstyle".
 */
export const faceClause = (
  mode: FaceMode,
  personImageIndex: number,
  expression?: string,
): string | null => {
  if (mode === 'none') return null;
  const who = `the person in the ${ordinal(personImageIndex)} image`;
  const features =
    'their face shape, eyes, nose, mouth, skin tone, hairline and hairstyle';
  if (mode === 'expression' && expression) {
    return `Use ${who} as the presenter. Keep ${features} completely unchanged so they are unmistakably the same real person; only their facial expression changes, to ${expression}. Do not beautify, restyle or age their face. Light them to match the scene, and blend them in naturally rather than as a pasted cut-out.`;
  }
  return `Use ${who} as the presenter. Keep their face exactly as it is in the photo: ${features}, as well as their natural facial expression, remain completely unchanged, so they are unmistakably the same real person. Do not beautify, restyle or re-pose their face. Light them to match the scene, and blend them in naturally rather than as a pasted cut-out.`;
};

/** One piece of text on the image. Its look cannot outlive its words. */
export interface Lettering {
  text: string;
  /** Font, colour and placement, or null for the default look. */
  style: string | null;
}

export interface ImageText {
  headline: Lettering | null;
  /** A smaller second line ("FROM FIRST PRINCIPLES"). */
  tagline?: Lettering | null;
  /** Anything else the user asked to see written, such as a badge. */
  others?: Lettering[];
}

/** What a writer may call the tag line, as a regex source. */
const TAGLINE = 'tag[ -]?line|sub-?title|sub-?heading';

/** Splits after commas and stops, so one clause can go without the rest. */
const clauses = (passage: string) => passage.split(/(?<=[,;.!?])\s+/);

/**
 * The style without clauses about words that are not in this text: told
 * about a tag line or an accent word it was never given, the image model
 * invents one.
 */
const ownStyle = ({ text, style }: Lettering, isHeadline = false) => {
  const kept = clauses(style?.trim() ?? '').filter((clause) => {
    if (isHeadline && new RegExp(TAGLINE, 'i').test(clause)) return false;
    const quoted = clause.matchAll(
      /(?<![\p{L}\p{N}])["'“‘](.+?)["'”’](?![\p{L}\p{N}])/gu,
    );
    return [...quoted].every(([, words]) =>
      text.toLowerCase().includes(words.toLowerCase()),
    );
  });
  return kept.join(' ').replace(/[\s,;.]+$/, '') || null;
};

/**
 * The scene without mentions of lettering the image does not have. A video
 * about subtitles or headlines names them in the scene's opening clause;
 * there they are the subject and stay.
 */
const withoutMention = (scene: string, name: string): string => {
  const named = new RegExp(`\\b(?:${name})\\b`, 'i');
  const topic = new RegExp(`\\b(?:${name})s?\\b`, 'i');
  if (!named.test(scene) || topic.test(clauses(scene)[0])) return scene;

  const mention = `(?:(?:the|a|an|any|its|smaller|small|bold|potential)\\s+)*(?:${name})\\b`;
  return (
    scene
      // "Space for the headline and tag line" keeps its headline, and "the
      // left is open for the headline" keeps its empty left.
      .replace(
        new RegExp(
          `(?<=headline)\\s+(?:and|with|plus)\\s+${mention}(?:\\s+(?:directly\\s+)?(?:beneath|below|under)(?:\\s+it)?)?`,
          'gi',
        ),
        '',
      )
      .replace(new RegExp(`\\s+for\\s+${mention}(?=\\s*[.,;])`, 'gi'), '')
      .split(/(?<=[.!?])\s+/)
      .map((sentence) => {
        const [main, ...more] = clauses(sentence);
        // Without its main clause the rest of a sentence is a fragment.
        if (named.test(main)) return '';
        return [main, ...more.filter((c) => !named.test(c))]
          .join(' ')
          .replace(/[,;]$/, '.');
      })
      .filter(Boolean)
      .join(' ')
  );
};

/** The lettering, quoted exactly and once, each piece with its own look. */
export const textClause = (
  family: ModelFamily,
  { headline, tagline, others = [] }: ImageText,
): string => {
  const pieces = [
    headline && {
      name: `headline "${headline.text}"`,
      look:
        ownStyle(headline, true) ??
        'a heavy, bold sans-serif with a thick dark outline, large and high-contrast',
    },
    tagline && {
      name: `smaller tag line "${tagline.text}"`,
      look:
        ownStyle(tagline) ??
        'a lighter matching style directly beneath the headline',
    },
    ...others.map((other) => ({
      name: `text "${other.text}"`,
      look: ownStyle(other) ?? 'a matching style, large enough to read',
    })),
  ].filter((piece) => piece !== null && piece !== undefined);

  if (family === 'openai') {
    if (pieces.length === 0) {
      return 'Text: none. No words, letters or numbers anywhere in the image.';
    }
    return `Text (EXACT, verbatim, ${pieces.length > 1 ? 'each ' : ''}appears once): ${pieces.map((p) => `${p.name} set in ${p.look}`).join('; ')}. No other text, and no labels on icons or diagrams.`;
  }
  if (pieces.length === 0) {
    return 'The image is purely visual, free of any words, letters or numbers.';
  }
  if (pieces.length === 1) {
    return `The only lettering in the image is the ${pieces[0].name}, spelled exactly as written and appearing once, set in ${pieces[0].look}; icons and diagram shapes carry no labels.`;
  }
  return `The only lettering in the image is the ${pieces.map((p) => `${p.name}, set in ${p.look}`).join('; the ')}. Each is spelled exactly as written and appears once; icons and diagram shapes carry no labels.`;
};

/** Puts the writer's scene and the fixed clauses together for one family. */
export const assembleImagePrompt = ({
  family,
  scene: written,
  text,
  face,
}: {
  family: ModelFamily;
  scene: string;
  text: ImageText;
  face: string | null;
}): string => {
  let scene = written.trim();
  if (!text.tagline) scene = withoutMention(scene, TAGLINE);
  if (!text.headline) scene = withoutMention(scene, 'headline');
  const lettering = textClause(family, text);
  if (family === 'openai') {
    return [
      OPENAI_RULES,
      `Image: ${scene}`,
      face && `Person: ${face}`,
      lettering,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [scene, face, lettering].filter(Boolean).join('\n\n');
};

/** Everything an edit keeps unless the requested change needs it. */
export const EDIT_LOCKS = {
  composition: 'the composition, framing and crop',
  person: "each person's identity, facial features and pose",
  expression: 'their facial expressions',
  text: 'all existing lettering and its exact wording',
  colours: 'the colour palette',
  lighting: 'the lighting',
  style: 'the overall art style',
  background: 'the background',
} as const;

export type EditLock = keyof typeof EDIT_LOCKS;

/**
 * Google's targeted-edit template: "Using the provided image, change only
 * the [element] … Keep everything else in the image exactly the same,
 * preserving the original style, lighting, and composition."
 */
export const assembleEditPrompt = ({
  change,
  unlocked,
  referenceCount,
}: {
  change: string;
  unlocked: EditLock[];
  referenceCount: number;
}): string => {
  // Removing or replacing a person takes their expression with them.
  const open = new Set<EditLock>(
    unlocked.includes('person') ? [...unlocked, 'expression'] : unlocked,
  );
  const kept = (Object.keys(EDIT_LOCKS) as EditLock[])
    .filter((lock) => !open.has(lock))
    .map((lock) => EDIT_LOCKS[lock]);
  const refs =
    referenceCount > 0
      ? ` The first image is the thumbnail being edited; the other ${referenceCount === 1 ? 'image is a reference' : `${referenceCount} images are references`} for the change.`
      : '';
  const keep =
    kept.length > 0
      ? ` Keep everything else exactly the same, preserving ${kept.join(', ')}.`
      : '';
  return `Using the provided image, make only this change: ${change.trim()}${refs}${keep}`;
};
