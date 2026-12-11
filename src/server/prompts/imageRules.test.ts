import { describe, expect, it } from 'vitest';
import {
  assembleEditPrompt,
  assembleImagePrompt,
  faceClause,
} from '@/server/prompts/imageRules';
import { parsePreferences } from '@/server/prompts/preferences';
import {
  BLOG_ARCHETYPES,
  YOUTUBE_ARCHETYPES,
  archetypeCatalogue,
} from '@/server/prompts/archetypes';

describe('assembleImagePrompt', () => {
  const scene = 'A YouTube thumbnail for a video about CDNs.';

  it('quotes the headline once, for Gemini in prose', () => {
    const prompt = assembleImagePrompt({
      family: 'gemini',
      scene,
      text: {
        headline: {
          text: 'WHAT IS CDN?',
          style: 'heavy white sans-serif, upper left',
        },
      },
      face: null,
    });
    expect(prompt.match(/"WHAT IS CDN\?"/g)).toHaveLength(1);
    expect(prompt).toContain('spelled exactly as written');
    expect(prompt).toContain('set in heavy white sans-serif, upper left;');
    expect(prompt).not.toMatch(/category:/i);
  });

  it.each(['gemini', 'openai'] as const)(
    'gives every piece of text its own words and look, for %s',
    (family) => {
      const prompt = assembleImagePrompt({
        family,
        scene,
        text: {
          headline: { text: 'THE AI BUBBLE', style: 'heavy white' },
          tagline: { text: 'are we about to lose it all?', style: 'thin grey' },
          others: [{ text: 'NEW EPISODE', style: 'white on a red badge' }],
        },
        face: null,
      });
      for (const [text, look] of [
        ['headline "THE AI BUBBLE"', 'heavy white'],
        ['tag line "are we about to lose it all\\?"', 'thin grey'],
        ['text "NEW EPISODE"', 'white on a red badge'],
      ]) {
        expect(prompt).toMatch(new RegExp(`${text},? set in ${look}`));
      }
      expect(prompt).toMatch(/no labels/);
    },
  );

  it('states there is no text when there is no headline', () => {
    expect(
      assembleImagePrompt({
        family: 'gemini',
        scene,
        text: { headline: null },
        face: null,
      }),
    ).toContain('free of any words');
  });

  it('leads with labelled rules for gpt-image', () => {
    const prompt = assembleImagePrompt({
      family: 'openai',
      scene,
      text: { headline: { text: 'IN 5 MIN', style: null } },
      face: null,
    });
    expect(prompt.startsWith('Purpose:')).toBe(true);
    expect(prompt).toContain(
      'Text (EXACT, verbatim, appears once): headline "IN 5 MIN"',
    );
  });
});

describe('lettering the image does not have', () => {
  const assemble = (
    scene: string,
    headline: { text: string; style: string | null } | null,
  ) =>
    assembleImagePrompt({
      family: 'gemini',
      scene,
      text: { headline },
      face: null,
    });

  it.each([
    [
      "elegant serif, white with the '7' in gold, upper left; the tag line smaller underneath in champagne gold",
      "elegant serif, white with the '7' in gold, upper left",
    ],
    ['heavy white, upper right. No tag line.', 'heavy white, upper right'],
    [
      "heavy white, upper left, 'ROBOTS' in blue, 'NEW EPISODE' on a red badge",
      "heavy white, upper left, 'ROBOTS' in blue",
    ],
  ])('leaves the headline only its own look: %s', (style, kept) => {
    expect(assemble('A scene.', { text: 'TENGO 7 ROBOTS', style })).toContain(
      `set in ${kept}; icons`,
    );
  });

  it('falls back to the default look when nothing of the style is left', () => {
    expect(
      assemble('A scene.', { text: 'HI', style: 'the tag line in yellow' }),
    ).toContain('set in a heavy, bold sans-serif');
  });

  it.each([
    [
      'A YouTube thumbnail about Docker. Space is left above for the headline and subtitle. Blue light.',
      'A YouTube thumbnail about Docker. Space is left above for the headline. Blue light.',
    ],
    [
      'A whale, seen up close. The whale sits centre, leaving the right open for the headline with the tag line beneath it. Blue light.',
      'A whale, seen up close. The whale sits centre, leaving the right open for the headline. Blue light.',
    ],
    [
      'A whale. It fills the left half, while the lower area is lit to house the subtitle. Blue light.',
      'A whale. It fills the left half. Blue light.',
    ],
    [
      'A whale. The tag line glows in gold below. Blue light.',
      'A whale. Blue light.',
    ],
  ])('takes a missing tag line out of the scene: %s', (scene, kept) => {
    const prompt = assemble(scene, { text: 'DOCKER', style: null });
    expect(prompt.split('\n\n')[0]).toBe(kept);
  });

  it('takes a missing headline out of the scene', () => {
    const prompt = assemble(
      'A samurai on a rooftop. He stands on the right, while the left is open for the headline and tag line. Rain falls.',
      null,
    );
    expect(prompt.split('\n\n')[0]).toBe(
      'A samurai on a rooftop. He stands on the right, while the left is open. Rain falls.',
    );
  });

  it('keeps subtitles that are what the video is about', () => {
    const about =
      'A YouTube thumbnail for a video about adding subtitles in CapCut. A phone shows a glowing subtitle bar.';
    expect(assemble(about, { text: 'CAPCUT', style: null })).toContain(about);
  });
});

describe('faceClause', () => {
  it('keeps the real face and expression by default', () => {
    const clause = faceClause('keep', 0)!;
    expect(clause).toContain('first image');
    expect(clause).toContain('natural facial expression');
    expect(clause).toContain('completely unchanged');
  });

  it('changes only the expression when asked', () => {
    const clause = faceClause('expression', 1, 'calm confidence')!;
    expect(clause).toContain('second image');
    expect(clause).toContain(
      'only their facial expression changes, to calm confidence',
    );
  });

  it('adds nothing when the user does not want to appear', () => {
    expect(faceClause('none', 0)).toBeNull();
  });
});

describe('assembleEditPrompt', () => {
  it('locks everything the change does not need', () => {
    const prompt = assembleEditPrompt({
      change: 'Make the headline red.',
      unlocked: ['text'],
      referenceCount: 0,
    });
    expect(prompt).toMatch(/^Using the provided image, make only this change/);
    expect(prompt).toContain("each person's identity");
    expect(prompt).not.toContain('lettering');
  });

  it('frees the expression along with the person it belongs to', () => {
    const prompt = assembleEditPrompt({
      change: 'Remove the person.',
      unlocked: ['person'],
      referenceCount: 0,
    });
    expect(prompt).not.toContain('facial expressions');
    expect(prompt).not.toContain("each person's identity");
  });

  it('explains which image is being edited when references come along', () => {
    expect(
      assembleEditPrompt({
        change: 'Add the logo.',
        unlocked: [],
        referenceCount: 1,
      }),
    ).toContain(
      'the first image is the thumbnail being edited'.replace('the', 'The'),
    );
  });
});

describe('parsePreferences', () => {
  it('keeps the face by default and ignores unknown values', () => {
    const prefs = parsePreferences('youtube', {
      category: ['coding'],
      colorScheme: ['not-a-colour'],
      bogus: ['x'],
    });
    expect(prefs).toMatchObject({ archetype: 'coding', face: 'keep' });
    expect(prefs.lines).toEqual([]);
  });

  it('maps an expression pick onto the face, and lists the rest', () => {
    const prefs = parsePreferences('youtube', {
      face: ['curious'],
      colorScheme: ['dark'],
    });
    expect(prefs.face).toBe('expression');
    expect(prefs.expression).toMatch(/curiosity/);
    expect(prefs.lines).toEqual([
      'What color scheme do you prefer? Dark & Moody (Black, dark grays, and deep purples)',
    ]);
  });

  it('maps blog types onto blog archetypes', () => {
    expect(
      parsePreferences('blog', { blogType: ['Technology'] }).archetype,
    ).toBe('technology');
  });

  it('survives junk input', () => {
    expect(parsePreferences('youtube', 'oops')).toEqual({
      face: 'keep',
      lines: [],
    });
  });
});

describe('archetype catalogue', () => {
  it('gives the classifier one line per archetype', () => {
    expect(archetypeCatalogue('youtube').split('\n')).toHaveLength(
      Object.keys(YOUTUBE_ARCHETYPES).length,
    );
    expect(archetypeCatalogue('blog').split('\n')).toHaveLength(
      Object.keys(BLOG_ARCHETYPES).length,
    );
  });

  it('offers only real archetypes in the questionnaire', async () => {
    const { youtubeQuestionarie } = await import('@/utils/questionarie');
    const category = youtubeQuestionarie.find((q) => q.id === 'category')!;
    for (const option of category.options) {
      expect(Object.hasOwn(YOUTUBE_ARCHETYPES, option.value)).toBe(true);
    }
  });
});
