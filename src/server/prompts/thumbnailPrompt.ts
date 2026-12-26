import 'server-only';
import { OpenAI } from 'openai';
import { llmFor } from '@/server/prompts/llm';
import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { CLASSIFIER_MODEL, PROMPT_MODEL } from '@/config/models';
import {
  archetypeCatalogue,
  archetypesFor,
  type ArchetypeId,
} from '@/server/prompts/archetypes';
import {
  assembleImagePrompt,
  faceClause,
  type Lettering,
  type ModelFamily,
} from '@/server/prompts/imageRules';
import {
  parsePreferences,
  type Preferences,
} from '@/server/prompts/preferences';
import {
  explicitTexts,
  fieldText,
  inventedWords,
  isFragment,
  isVerbatim,
  lostNegation,
  sameText,
  shortTitle,
  tokens,
} from '@/server/prompts/textOrigin';

/**
 * Turns a user's request into an image prompt, in two steps.
 *
 * 1. Classify: a small model sees one line per archetype and picks the
 *    design that fits (skipped when the user picked one).
 * 2. Write: the prompt model sees only that archetype's recipe, the user's
 *    preferences and any attached photos, and writes the scene.
 *
 * The image model then gets a focused prompt plus fixed clauses for text and
 * faces (imageRules.ts) and never sees the design catalogue. Feeding every
 * category to the writer at once, as before, made it blend recipes and
 * override what the user asked for.
 */

export interface ThumbnailBrief {
  /** The user's request, or the extracted article for blog covers. */
  request: string;
  kind: 'youtube' | 'blog';
  /** Which image model family the prompt is written for. */
  family: ModelFamily;
  /** The questionnaire answers, as the client sent them. */
  answers?: unknown;
  /** Photos the user attached, in the order the image model receives them. */
  referenceImageUrls?: string[];
}

export interface ThumbnailPrompt {
  valid_prompt: boolean;
  /** The image prompt, or a message for the user when invalid. */
  response: string;
  needs_factual_grounding?: boolean;
  archetype?: ArchetypeId;
  /** The archetype's human label, e.g. "Coding / dev". */
  archetypeLabel?: string;
  headline?: string | null;
  /** Whether a real person from the attached photos is in the design. */
  features_person?: boolean;
  /** A short first-person note to the user about the design choices. */
  reply?: string;
}

const classify = async (
  brief: ThumbnailBrief,
): Promise<{ usable: boolean; reason: string; archetype: string }> => {
  const ids = Object.keys(archetypesFor(brief.kind)) as [string, ...string[]];
  const schema = z.object({
    usable: z.boolean(),
    reason: z
      .string()
      .describe(
        'When not usable: one friendly sentence for the user. Else "".',
      ),
    archetype: z.enum(ids),
  });

  const completion = await llmFor(CLASSIFIER_MODEL).chat.completions.parse({
    model: CLASSIFIER_MODEL,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content: `You triage requests for a ${brief.kind === 'blog' ? 'blog cover image' : 'YouTube thumbnail'} generator.

usable: true for any request with a discernible subject, topic, title or described scene, in any language, however short, playful or detailed. A title is never required: "iron man on india" and a paragraph describing a scene are both usable, and so is a single word or theme ("react", "crazy giveaway"), slang and emoji included. false only for empty text, keyboard mashing, or text with no subject at all. Never judge taste or content.

archetype: the single design archetype that best fits the request, from:
${archetypeCatalogue(brief.kind)}
If none fits clearly, pick the closest.`,
      },
      { role: 'user', content: brief.request.slice(0, 6000) },
    ],
    response_format: zodResponseFormat(schema, 'triage'),
  });

  const parsed = completion.choices[0]?.message.parsed;
  if (!parsed) throw new Error('Classifier returned no result');
  return parsed;
};

const lettering = z.object({
  text: z.string(),
  style: z
    .string()
    .nullable()
    .describe('In English: the font, colour and placement of this text only.'),
});

const writerSchema = z.object({
  requested_text: z
    .array(z.string())
    .describe(
      'Every text the user said to put on the image, each copied character for character. [] when they dictated none; a video title or topic is not dictated text.',
    ),
  scene: z.string(),
  headline: lettering.nullable(),
  tagline: lettering.nullable(),
  other_text: z
    .array(lettering)
    .describe(
      'Requested texts that are neither the headline nor the tagline, such as a badge or split-screen labels. Usually [].',
    ),
  person_image: z
    .number()
    .int()
    .nullable()
    .describe(
      '1-based index of the attached image showing the person, or null',
    ),
  needs_web_search: z.boolean(),
  expression: z
    .string()
    .nullable()
    .describe(
      'The words of the request that ask for the presenter\'s facial expression, copied exactly ("shocked", "smiling confidently"). null when it asks for none, which is usual, or asks to keep their own. Never inferred from the topic, title or mood.',
    ),
  reply: z.string(),
});

type Written = z.infer<typeof writerSchema>;

const peopleRules = (prefs: Preferences, photoCount: number): string => {
  const position = prefs.lines.find((l) => l.startsWith('Where should you'));
  if (photoCount > 0 && prefs.face !== 'none') {
    return `The user attached photos and wants to appear as the presenter. A fixed instruction added after your scene keeps their real face, so refer to them only as "the presenter", place them in the composition${position ? ` (${position})` : ''}, and describe what they wear as it appears in the photo. Never describe or alter their face, age, hair or expression in scene; if the request itself asks for an expression ("shocked image of me"), copy those words into expression instead. A dramatic title or a clickbait style is not such a request: leave expression null. Set person_image to the image that shows them.`;
  }
  if (photoCount > 0) {
    return 'The user attached photos but does not want to appear: feature no person from them. Use the photos only for the objects, logos or style they show. Set person_image to null.';
  }
  if (prefs.person === 'none') {
    return 'No people in the image: build it from objects, text space and setting.';
  }
  if (prefs.person === 'presenter') {
    return 'Include one presenter (an invented person) with an expression that suits the recipe.';
  }
  return 'Include a person only when the request mentions one (a presenter, "me", a named person or character). Otherwise build the image from objects, setting and space for the headline.';
};

const writerInstructions = (
  brief: ThumbnailBrief,
  archetype: ArchetypeId,
  prefs: Preferences,
): string => {
  const recipe = archetypesFor(brief.kind)[archetype];
  const photos = brief.referenceImageUrls?.length ?? 0;
  const purpose =
    brief.kind === 'blog'
      ? 'An editorial cover image for an article about …'
      : 'A YouTube thumbnail for a video about …';

  return `You are the art director at ThumbAI. You write the brief that an image model renders as a ${brief.kind === 'blog' ? 'blog cover image' : 'YouTube thumbnail'}.

THE USER'S REQUEST COMES FIRST
- Everything concrete the user asked for appears as asked: named people, characters, brands, places, objects, actions, art style ("3D", "anime", "photoreal"), colours and layout instructions.
- Never add restrictions the user did not ask for, and never swap a requested element for a safer or vaguer one. "Iron Man in India" means Iron Man in a recognisably Indian setting, and a named public figure appears as themselves, not as a logo or symbol standing in for them.
- The design recipe only fills in what the user left open.${brief.kind === 'blog' ? '\n- Ground every choice in the supplied article. Never invent facts, numbers or product names it does not support.' : ''}

DESIGN RECIPE: ${recipe.label}
${recipe.recipe}
${prefs.lines.length > 0 ? `\nTHE USER'S PREFERENCES (follow them)\n${prefs.lines.map((l) => `- ${l}`).join('\n')}\n` : ''}
PEOPLE
${peopleRules(prefs, photos)}
${photos > 0 ? `\nATTACHED IMAGES\n${photos} image(s) are attached, in order. Refer to them by position ("the first image"). Describe their contents accurately and never contradict what you see.\n` : ''}
HEADLINE
- If the request says what text goes on the image, in any language ("Text on the thumbnail:", "with the text", "write", "headline:", "smaller text", "un texto que diga"), list every such text in requested_text and place each one exactly once, character for character and at any length: the main one is headline, a smaller second line is tagline, and anything else (a badge, a sign, one label per side of a split) goes in other_text. Add no text of your own beside a requested headline. The limits below are for hooks you write, not for requested text.
- If the request asks for its title to be shown ("place the title at the top", "main title text"), headline is that title exactly, up to 6 words; longer titles get the hook rule.
- Quotes alone do not make text a headline: a quoted video title or topic ('for topic "Lets design Netflix from first principles"') is the title. One of up to 5 words is the headline whole, word for word ("This wasn't the plan" is "THIS WASN'T THE PLAN"); for a longer one the hook rule below applies.
- Otherwise, if the request is a video title or topic, write a 1-4 word hook following the recipe's text guidance. Every word in it must appear in the request: shortening, reordering, plurals and fixing obvious typos are fine ("5AM FOR 30 DAYS"), but keep a number the user wrote when it is the hook ("7 MISTAKES"), and never add a word, idea, claim, slogan or number the user did not write ("best budget laptops" is "BEST BUDGET LAPTOPS", never "10 BEST LAPTOPS"). A hook never says the opposite of the title: when the words you keep are negated ("not", "never", "don't", "wasn't"), keep the negation too.
- tagline: optional, at most 4 words, only when the title has a second part worth keeping that the headline left out, again using only the user's words. "Lets design Netflix from first principles" → headline "DESIGN NETFLIX", tagline "FROM FIRST PRINCIPLES". Otherwise null: never a symbol, a dash or the whole request.
- Otherwise headline is null: when the request describes a scene or artwork rather than naming a video topic (for example "show me afraid in a garage holding roller skates"), or asks for no text.
- Never more than 5 words in a headline you write.
- Each text has its own style: font weight, colour, outline and placement, fitted to the composition. The headline's may colour the single most important word in an accent such as the brand's own colour (for example "heavy white condensed sans-serif with 'NETFLIX' in Netflix red, upper left"); a tagline's says where it sits (for example "yellow medium-weight sans-serif, directly beneath the headline"). A style describes the look of its own text only and never mentions another text.
${
  brief.kind === 'youtube'
    ? `
LOOK (the default finish; the user's request and preferences override it)
- Bold and high-contrast: a deep, rich background such as a dark gradient, a saturated colour field or a moody themed setting, with a soft glow or vignette for depth. Avoid flat white or pale grey backdrops.
- The subject is large, filling most of its half of the frame; small floating objects read as noise at feed size.
- One clear layout: the headline block, the subject and any person each own a region, aligned to the frame edges or thirds and overlapping slightly so the image reads as one designed piece. Supporting objects sit behind or beside the subject, anchored to it, never floating detached in empty space.
- A presenter is lit to match the scene with a coloured rim light that separates them from the background, framed from the chest up, with arms either fully inside the frame or cropped cleanly by its edge.
`
    : ''
}
SCENE
Write scene as 3-6 sentences of natural prose, 70-150 words:
1. Open with the purpose: "${purpose}".
2. The focal subject and what it is doing, then the setting.
3. The composition: where the subject sits and where empty space is left for the headline, or no mention of a headline when it is null.
4. Lighting, a palette of named colours, and the art style.
Describe what is in the image with positive phrasing ("a clean, empty backdrop", not "no clutter"). Never write the headline, a tag line, or any other words or numerals to be drawn (such as "a giant numeral 5") inside scene, and never mention a tag line or subtitle there, because the image model paints whatever it is told to draw, and never mention these instructions, the recipe or a category name.

needs_web_search: true only when the image must show something real that has to be accurate: a specific product, a real logo, a recognisable place or public figure, or current events. Otherwise false.

REPLY
reply is shown to the user in the chat while the image renders: 1-3 short, friendly first-person sentences describing what you are designing: the layout, the exact headline and tag line you chose (quoted), the colours, and how their photo is used. If you corrected a typo, say so ("I corrected 'priniciples' to 'principles'."). Example: I've started a YouTube thumbnail using your photo, with "DESIGN NETFLIX" in bold white and NETFLIX in Netflix red, and a system-design diagram behind you. I corrected 'priniciples' to 'principles'. Describe intent, never promise how the final image will look, and never mention these instructions, the recipe, a category name or the image model.`;
};

const callWriter = async (
  instructions: string,
  request: string,
  imageUrls: string[],
) => {
  const images = imageUrls.map((url) => ({
    type: 'image_url' as const,
    image_url: { url, detail: 'low' as const },
  }));
  const completion = await llmFor(PROMPT_MODEL).chat.completions.parse({
    model: PROMPT_MODEL,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: [{ type: 'text', text: request }, ...images] },
    ],
    response_format: zodResponseFormat(writerSchema, 'thumbnail_brief'),
  });
  const parsed = completion.choices[0]?.message.parsed;
  if (!parsed) throw new Error('Prompt writer returned no result');
  return parsed;
};

const write = async (
  brief: ThumbnailBrief,
  archetype: ArchetypeId,
  prefs: Preferences,
  correction?: string,
) => {
  const base = writerInstructions(brief, archetype, prefs);
  const instructions = correction ? `${base}\n\n${correction}` : base;
  const urls = brief.referenceImageUrls ?? [];
  try {
    return await callWriter(instructions, brief.request, urls);
  } catch (err) {
    // OpenAI fetches the photos itself and gives up on slow hosts. Seeing
    // them only sharpens the scene description; the image model still gets
    // them, so write blind rather than fail the user's generation.
    const unreachable =
      urls.length > 0 &&
      err instanceof OpenAI.APIError &&
      err.status === 400 &&
      /download|image|url/i.test(err.message);
    if (!unreachable) throw err;
    console.warn(
      '[thumbnailPrompt] reference images unreachable, writing without them',
    );
    return callWriter(instructions, brief.request, []);
  }
};

/**
 * The writer sometimes fills an empty tag line with "/", "null" or the whole
 * title; any of those would be painted on the image.
 */
const cleanTagline = (raw: string | null, request: string): string | null => {
  const t = raw?.trim().replace(/^[\s/|.\-–—]+|[\s/|.\-–—]+$/g, '') ?? '';
  if (!/[\p{L}\p{N}]/u.test(t) || /\bnull\b/i.test(t)) return null;
  if (t.split(/\s+/).length > 4) return null;
  if (inventedWords(t, request).length > 0) return null;
  return t;
};

/**
 * The expression the user asked for, or null. Changing the expression makes
 * the image model redraw the whole face, which costs the likeness, and the
 * writer sometimes fills one in from the mood of the title. Only words the
 * user wrote count.
 */
const requestedExpression = (
  raw: string | null,
  request: string,
): string | null => {
  const words = raw?.replace(/^[\s/]+|[\s/]+$/g, '');
  if (!words || tokens(words).length === 0) return null;
  // "Keep my natural expression" asks for no change.
  if (/\b(keep|same|own|unchanged)\b|natural (facial )?expression/i.test(words))
    return null;
  if (isVerbatim(words, request)) return words;
  // Word matching can't follow a request in another script and lets all pass.
  const latin = /[a-z]/i.test(request);
  return latin && inventedWords(words, request).length === 0 ? words : null;
};

/** Still-invented words after the retry are dropped, not painted. */
const dropInvented = (raw: string | null, request: string): string | null => {
  const text = raw?.trim();
  if (!text) return null;
  if (inventedWords(text, request).length === 0) return text;
  const kept = text
    .split(/\s+/)
    .filter((word) => !inventedWords(word, request).length);
  const left = kept.join(' ');
  return isFragment(left) ? null : left;
};

/**
 * The text the user dictated, word for word. Recognised phrasings come first
 * as they carry the user's own letter case; the writer's list adds other
 * phrasings and languages, believed only when the text is in the request. A
 * blog brief is an article, where a quote dictates nothing.
 */
const dictatedTexts = (brief: ThumbnailBrief, written: Written): string[] =>
  brief.kind === 'blog'
    ? []
    : [
        ...explicitTexts(brief.request),
        ...written.requested_text.filter((t) => isVerbatim(t, brief.request)),
      ];

const allLettering = (w: Written): Lettering[] =>
  [w.headline, w.tagline, ...w.other_text].filter((l) => l !== null);

/** What the writer should fix in its draft's lettering, or null. */
const letteringFault = (
  brief: ThumbnailBrief,
  written: Written,
): string | null => {
  const dictated = dictatedTexts(brief, written);
  const placed = allLettering(written).map((l) => l.text);
  // Only recognised phrasings force a redraft: the writer may have listed a
  // plain title by mistake, and insisting would paint it in full.
  const missing =
    brief.kind === 'blog'
      ? []
      : explicitTexts(brief.request).filter(
          (d) => !placed.some((t) => sameText(t, d)),
        );
  // An invented word is a claim the user never made ("FAST", "10 BEST").
  const invented = placed
    .filter((t) => !dictated.some((d) => sameText(d, t)))
    .flatMap((t) => inventedWords(t, brief.request));
  // A short title replaces the headline whole; see settleLettering.
  const hook = written.headline?.text;
  const negation =
    hook &&
    brief.kind === 'youtube' &&
    !shortTitle(brief.request) &&
    !dictated.some((d) => sameText(d, hook))
      ? lostNegation(hook, brief.request)
      : null;
  const faults = [
    negation &&
      `your previous headline "${hook}" left out the negation ("${negation}" in the request), so it says the opposite of the title. Keep the negation in the headline.`,
    invented.length > 0 &&
      `your previous draft put words on the image that the user never wrote (${invented.join(', ')}). Use only the user's own words for headline and tagline.`,
    missing.length > 0 &&
      `your previous draft left out text the request seems to put on the image (${missing.map((t) => `"${t}"`).join(', ')}). If the user asked to see it written, place it exactly as they wrote it.`,
  ].filter(Boolean);
  return faults.length > 0 ? `CORRECTION: ${faults.join(' ')}` : null;
};

/**
 * The lettering that goes on the image. Text the user dictated is kept as
 * they wrote it; the limits on hooks apply only to words the writer chose.
 */
const settleLettering = (brief: ThumbnailBrief, written: Written) => {
  const dictated = dictatedTexts(brief, written);
  const settle = (
    line: Lettering | null,
    clean: (text: string, request: string) => string | null,
  ): Lettering | null => {
    if (!line) return null;
    const text =
      dictated.find((d) => sameText(d, line.text)) ??
      clean(line.text, brief.request);
    return text ? { ...line, text } : null;
  };

  let headline = settle(written.headline, dropInvented);
  let tagline = settle(written.tagline, cleanTagline);
  const others = written.other_text
    .map((line) => settle(line, () => null))
    .filter((line) => line !== null);

  // A short title is shown whole: cut down, it can lose its meaning. The
  // writer's version stays when it only restyled it ("THIS WASN'T THE PLAN!").
  const title = brief.kind === 'blog' ? null : shortTitle(brief.request);
  const shown = headline?.text ?? '';
  if (
    title &&
    written.headline &&
    !dictated.some((d) => sameText(d, shown)) &&
    tokens(shown).join(' ') !== tokens(title).join(' ')
  ) {
    headline = {
      text: title.toUpperCase(),
      style: written.headline.style,
    };
    // Its words may have been split over the two lines.
    const used = new Set(tokens(title));
    if (tagline && tokens(tagline.text).every((w) => used.has(w))) {
      tagline = null;
    }
  }

  const field = brief.kind === 'blog' ? null : fieldText(brief.request);
  if (
    field &&
    ![headline, tagline, ...others].some((l) => l && sameText(l.text, field))
  ) {
    headline = { text: field, style: headline?.style ?? null };
  }

  // A tag line needs a headline to sit under.
  if (!headline) {
    const asked = dictated.some((d) => tagline && sameText(d, tagline.text));
    headline = asked ? tagline : null;
    tagline = null;
  }
  // Drawn twice is as wrong as not drawn.
  const [first, second, ...rest] = [headline, tagline, ...others].map(
    (line, i, all) =>
      line && all.findIndex((l) => l && sameText(l.text, line.text)) === i
        ? line
        : null,
  );
  return {
    headline: first,
    tagline: second,
    others: rest.filter((line) => line !== null),
  };
};

/**
 * The image model draws every quoted string, so lettering quoted in the
 * scene as well as in the text clause would be drawn twice.
 */
const unquote = (scene: string, texts: [Lettering | null, string][]): string =>
  texts.reduce<string>((out, [line, name]) => {
    if (!line?.text.trim()) return out;
    const escaped = line.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return out.replace(new RegExp(`["'“‘]${escaped}["'”’]`, 'gi'), name);
  }, scene);

export const generateThumbnailPrompt = async (
  brief: ThumbnailBrief,
): Promise<ThumbnailPrompt> => {
  const prefs = parsePreferences(brief.kind, brief.answers);
  const triage = await classify(brief);

  if (!triage.usable) {
    return {
      valid_prompt: false,
      response:
        triage.reason ||
        'Tell me what the video or article is about and I will design it.',
    };
  }

  const archetype = (prefs.archetype ?? triage.archetype) as ArchetypeId;
  let written = await write(brief, archetype, prefs);
  const fault = letteringFault(brief, written);
  if (fault) written = await write(brief, archetype, prefs, fault);
  const text = settleLettering(brief, written);
  const photos = brief.referenceImageUrls?.length ?? 0;

  const personIndex =
    written.person_image !== null &&
    written.person_image >= 1 &&
    written.person_image <= photos
      ? written.person_image - 1
      : // "me" with a photo attached is the photo, even when the writer
        // forgot to say which one.
        photos > 0 && /\b(me|my|myself|i)\b/i.test(brief.request)
        ? 0
        : null;
  // A picked expression wins; otherwise one the request asks for
  // ("shocked image of me") replaces the photo's own.
  const asked = requestedExpression(written.expression, brief.request);
  const face =
    personIndex === null
      ? null
      : prefs.face === 'keep' && asked
        ? faceClause('expression', personIndex, asked)
        : faceClause(prefs.face, personIndex, prefs.expression);

  return {
    valid_prompt: true,
    response: assembleImagePrompt({
      family: brief.family,
      // The draft's own lettering: a line that was cut may be quoted here too.
      scene: unquote(written.scene, [
        [written.headline, 'the headline'],
        [written.tagline, 'the tag line'],
        ...written.other_text.map((l): [Lettering, string] => [l, 'the text']),
      ]),
      text,
      face,
    }),
    needs_factual_grounding: written.needs_web_search,
    archetype,
    archetypeLabel: archetypesFor(brief.kind)[archetype]?.label,
    headline: text.headline?.text ?? null,
    features_person: face !== null,
    // The note quotes the draft's headline; show the one that is drawn.
    reply:
      unquote(written.reply, [
        [text.headline && written.headline, `"${text.headline?.text}"`],
      ]).trim() || undefined,
  };
};
