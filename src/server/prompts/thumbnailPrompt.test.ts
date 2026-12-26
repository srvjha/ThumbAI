import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateThumbnailPrompt } from '@/server/prompts/thumbnailPrompt';

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }));

vi.mock('@/server/prompts/llm', () => ({
  llmFor: () => ({ chat: { completions: { parse } } }),
}));

const reply = (parsed: unknown) => ({ choices: [{ message: { parsed } }] });

const draft = (over: Record<string, unknown> = {}) => ({
  requested_text: [],
  scene: 'A YouTube thumbnail for a video about robots. A robot stands left.',
  headline: null,
  tagline: null,
  other_text: [],
  person_image: null,
  needs_web_search: false,
  expression: null,
  reply: 'On it.',
  ...over,
});

const line = (text: string, style: string | null = null) => ({ text, style });

/** Runs a request against these writer drafts, the first one being triaged. */
const run = (
  request: string,
  drafts: ReturnType<typeof draft>[],
  kind: 'youtube' | 'blog' = 'youtube',
  photos?: string[],
) => {
  parse.mockResolvedValueOnce(
    reply({
      usable: true,
      reason: '',
      archetype: kind === 'blog' ? 'technology' : 'coding',
    }),
  );
  for (const d of drafts) parse.mockResolvedValueOnce(reply(d));
  return generateThumbnailPrompt({
    request,
    kind,
    family: 'gemini',
    referenceImageUrls: photos,
  });
};

const writerCalls = () => parse.mock.calls.length - 1;
const times = (prompt: string, text: string) =>
  prompt.split(`"${text}"`).length - 1;

beforeEach(() => {
  parse.mockReset();
});

const ROBOTS = `Elegant, premium, sophisticated YouTube thumbnail for a Spanish video about artificial intelligence and the fourth industrial revolution. The woman from the photo on the right, smiling confidently, keep her real likeness exactly. Soft cinematic lighting. Refined palette of deep navy and charcoal with gold and champagne accents. Behind her, subtle minimal AI elements: a sleek humanoid robot silhouette and soft holographic lines, not cartoonish. Clean classy serif or modern sans-serif title text "TENGO 7 ROBOTS" with the 7 in gold, and smaller text "La IA lo cambia todo". Professional, high-end, uncluttered.
Text on the thumbnail: "TENGO 7 ROBOTS"`;

describe('text the user dictated', () => {
  it('draws a second line of any length word for word', async () => {
    const r = await run(ROBOTS, [
      draft({
        requested_text: ['TENGO 7 ROBOTS', 'La IA lo cambia todo'],
        headline: line('TENGO 7 ROBOTS', "elegant serif with the '7' in gold"),
        tagline: line('LA IA LO CAMBIA TODO', 'champagne gold, underneath'),
      }),
    ]);
    expect(writerCalls()).toBe(1);
    expect(r.headline).toBe('TENGO 7 ROBOTS');
    expect(times(r.response, 'TENGO 7 ROBOTS')).toBe(1);
    expect(r.response).toContain(
      'tag line "La IA lo cambia todo", set in champagne gold, underneath',
    );
  });

  it('asks again for a line the draft left out', async () => {
    const headline = line('TENGO 7 ROBOTS');
    const r = await run(ROBOTS, [
      draft({ headline }),
      draft({ headline, tagline: line('La IA lo cambia todo') }),
    ]);
    expect(writerCalls()).toBe(2);
    expect(parse.mock.calls[2][0].messages[0].content).toContain(
      'left out text the request seems to put on the image ("La IA lo cambia todo")',
    );
    expect(times(r.response, 'La IA lo cambia todo')).toBe(1);
  });

  it('never mentions a line that is still missing after the redraft', async () => {
    const bad = draft({
      scene:
        'A YouTube thumbnail for a video about AI. Space is left for the headline and tag line.',
      headline: line(
        'TENGO 7 ROBOTS',
        'elegant serif, upper left; the tag line smaller underneath in champagne gold',
      ),
    });
    const r = await run(ROBOTS, [bad, bad]);
    expect(r.response).not.toMatch(/tag ?line|champagne/i);
    expect(r.response).toContain('set in elegant serif, upper left;');
  });

  it("always draws the composer's text field", async () => {
    const bad = draft({ headline: line('DOCKER') });
    const r = await run(
      'Docker crash course\nText on the thumbnail: "LEARN ALL OF IT IN 1 HOUR"',
      [bad, bad],
    );
    expect(r.headline).toBe('LEARN ALL OF IT IN 1 HOUR');
  });

  it('believes the writer on phrasings it alone understands', async () => {
    const r = await run(
      'Una paella. Abajo pequeño «el secreto de mi abuela valenciana»',
      [
        draft({
          requested_text: ['el secreto de mi abuela valenciana'],
          headline: line('PAELLA'),
          tagline: line('el secreto de mi abuela valenciana'),
        }),
      ],
    );
    expect(times(r.response, 'el secreto de mi abuela valenciana')).toBe(1);
  });

  it('draws labels and badges without a headline', async () => {
    const r = await run(
      "garage makeover, write 'BEFORE' on the left and write 'AFTER' on the right",
      [
        draft({
          headline: null,
          other_text: [line('BEFORE', 'left'), line('AFTER', 'right')],
        }),
      ],
    );
    expect(r.headline).toBeNull();
    expect(r.response).toContain(
      'the text "BEFORE", set in left; the text "AFTER", set in right.',
    );
  });
});

describe('text the writer chose', () => {
  it('drops an overlong tag line along with every mention of it', async () => {
    const r = await run('Why robots are changing how we build cars today', [
      draft({
        scene:
          'A YouTube thumbnail for a video about robots. A robot stands left, with "changing how we build cars today" glowing beside it.',
        headline: line('ROBOTS', 'heavy white; the tag line in yellow beneath'),
        tagline: line('changing how we build cars today', 'yellow'),
      }),
    ]);
    expect(r.headline).toBe('ROBOTS');
    expect(r.response).not.toMatch(/tag ?line|yellow|build cars/i);
    expect(r.response).toContain('A robot stands left.');
  });

  it('keeps a hook and tag line taken from a quoted topic', async () => {
    const r = await run(
      'Make a thumbnail for topic "Lets design Netflix from first principles"',
      [
        draft({
          headline: line('DESIGN NETFLIX'),
          tagline: line('FROM FIRST PRINCIPLES', 'yellow beneath'),
        }),
      ],
    );
    expect(writerCalls()).toBe(1);
    expect(r.headline).toBe('DESIGN NETFLIX');
    expect(r.response).toContain(
      'tag line "FROM FIRST PRINCIPLES", set in yellow beneath',
    );
  });

  it('does not redraft for a title the writer listed by mistake', async () => {
    const r = await run('I tried waking up at 5am for 30 days', [
      draft({
        requested_text: ['I tried waking up at 5am for 30 days'],
        headline: line('5AM FOR 30 DAYS'),
      }),
    ]);
    expect(writerCalls()).toBe(1);
    expect(r.headline).toBe('5AM FOR 30 DAYS');
  });

  it('redrafts invented words, then drops them', async () => {
    const bad = draft({
      headline: line('ROBOTS FAST', "white with 'FAST' in red, upper left"),
      other_text: [line('SUBSCRIBE')],
    });
    const r = await run('how robots work', [bad, bad]);
    expect(writerCalls()).toBe(2);
    expect(r.headline).toBe('ROBOTS');
    expect(r.response).not.toMatch(/FAST|SUBSCRIBE/);
  });

  it('takes nothing quoted in an article as dictated', async () => {
    const r = await run(
      'Title: Job queues in Postgres\nArticle text: write "SELECT 1" and watch.',
      [
        draft({
          requested_text: ['SELECT 1'],
          headline: line('JOB QUEUES'),
          other_text: [line('SELECT 1')],
        }),
      ],
      'blog',
    );
    expect(writerCalls()).toBe(1);
    expect(r.headline).toBe('JOB QUEUES');
    expect(r.response).not.toContain('SELECT 1');
  });
});

describe('a short title the user quoted', () => {
  const request =
    'a video with title "This wasn\'t the plan" and 2026-2027 in the dark theme';

  it.each(['THE PLAN!', 'PLANS', 'THE TWIST', 'THIS', "THIS WASN'T IT!"])(
    'is shown whole, not as "%s"',
    async (hook) => {
      const bad = draft({
        headline: line(hook, 'heavy white, upper left'),
        tagline: line('2026-2027', 'blue beneath'),
        reply: `I set "${hook}" in white.`,
      });
      const r = await run(request, [bad, bad]);
      expect(r.headline).toBe("THIS WASN'T THE PLAN");
      expect(r.response).toContain(
        `headline "THIS WASN'T THE PLAN", set in heavy white, upper left`,
      );
      expect(r.response).toContain('tag line "2026-2027"');
      expect(r.reply).toBe(`I set "THIS WASN'T THE PLAN" in white.`);
    },
  );

  it("keeps the writer's punctuation", async () => {
    const r = await run(request, [
      draft({ headline: line("THIS WASN'T THE PLAN!") }),
    ]);
    expect(r.headline).toBe("THIS WASN'T THE PLAN!");
  });

  it('is not split over two lines', async () => {
    const r = await run(request, [
      draft({ headline: line('THE PLAN'), tagline: line("THIS WASN'T") }),
    ]);
    expect(times(r.response, "THIS WASN'T")).toBe(0);
    expect(times(r.response, "THIS WASN'T THE PLAN")).toBe(1);
  });

  it('gives way to other text, and to no text', async () => {
    const other = await run(`${request}\nText on the thumbnail: "OOPS"`, [
      draft({ headline: line('OOPS') }),
    ]);
    expect(other.headline).toBe('OOPS');
    const none = await run(`${request}, no text`, [draft()]);
    expect(none.headline).toBeNull();
  });
});

describe('a hook the writer chose', () => {
  it('is redrafted when it reverses the title', async () => {
    const r = await run("Why I don't use React anymore in 2026", [
      draft({ headline: line('USE REACT') }),
      draft({ headline: line("DON'T USE REACT") }),
    ]);
    expect(writerCalls()).toBe(2);
    expect(r.headline).toBe("DON'T USE REACT");
  });

  it('is left out when only a fragment of it is real', async () => {
    const bad = draft({ headline: line('THE SHOCKER') });
    const r = await run('how robots work', [bad, bad]);
    expect(r.headline).toBeNull();
  });
});

describe("the presenter's expression", () => {
  const PLAN =
    'Generate a youtube thumbnail a video with title "This wasn\'t the plan" and 2026-2027 in the dark theme have me in it and make the title a bit clickbaity in styling';
  const withPhoto = (request: string, expression: string | null) =>
    run(request, [draft({ person_image: 1, expression })], 'youtube', [
      'https://fal.media/me.png',
    ]);

  it.each([
    null,
    'skeptical',
    'disappointed and slightly worried',
    '/neutral or subtly concerned (use as visible in the photo, no alteration)',
    '/',
  ])('stays their own when the user asked for none: %s', async (invented) => {
    const { response } = await withPhoto(PLAN, invented);
    expect(response).toContain('Keep their face exactly as it is in the photo');
    expect(response).not.toContain('facial expression changes');
  });

  it.each(['/keep my natural expression/', 'natural expression'])(
    'stays their own when they ask to keep it: %s',
    async (copied) => {
      const { response } = await withPhoto(
        'Docker in 10 minutes, me on the left, keep my natural expression',
        copied,
      );
      expect(response).not.toContain('facial expression changes');
    },
  );

  it('says whether the person is in the design at all', async () => {
    const withMe = await withPhoto(PLAN, null);
    const logoOnly = await run('Docker crash course', [draft()], 'youtube', [
      'https://fal.media/logo.png',
    ]);
    expect(withMe.features_person).toBe(true);
    expect(logoOnly.features_person).toBe(false);
  });

  it('is not invented for a request in another script', async () => {
    const { response } = await withPhoto('मेरी फोटो के साथ थंबनेल', 'worried');
    expect(response).not.toContain('facial expression changes');
  });

  it.each([
    ['shocked image of me next to a bitcoin chart', 'shocked'],
    ['me smiling confidently, React course', 'smiling confidently'],
    ['yo con cara de sorpresa, curso de React', 'cara de sorpresa'],
  ])('changes when the user asked for one: %s', async (request, expression) => {
    const { response } = await withPhoto(request, expression);
    expect(response).toContain(
      `only their facial expression changes, to ${expression}`,
    );
  });
});
