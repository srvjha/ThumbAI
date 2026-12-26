import { describe, expect, it } from 'vitest';
import {
  explicitTexts,
  fieldText,
  isVerbatim,
  lostNegation,
  sameText,
  shortTitle,
} from '@/server/prompts/textOrigin';

describe('explicitTexts', () => {
  it.each([
    [
      'title text "TENGO 7 ROBOTS", smaller text "La IA lo cambia todo"',
      ['TENGO 7 ROBOTS', 'La IA lo cambia todo'],
    ],
    [
      'headline: "DOCKER" and subtitle “learn it today”',
      ['DOCKER', 'learn it today'],
    ],
    ["write 'DON'T STOP' in red, tagline 'not yet'", ["DON'T STOP", 'not yet']],
    ['a red badge that says "NEW EPISODE"', ['NEW EPISODE']],
    [
      'con el texto «PAELLA» y el subtítulo "de mi abuela"',
      ['PAELLA', 'de mi abuela'],
    ],
    ['yazı: "AĞRI BİTTİ"', ['AĞRI BİTTİ']],
  ])('reads every text the user dictates: %s', (request, texts) => {
    expect(explicitTexts(request)).toEqual(texts);
  });

  it('lists a text once, in the spelling that came first', () => {
    expect(
      explicitTexts('title text "Robots"\nText on the thumbnail: "ROBOTS"'),
    ).toEqual(['Robots']);
  });

  it.each([
    'Make a youtube thumbnail for topic "Lets design Netflix from first principles"',
    'Create a thumbnail for title "Scaling Postgres" and keep the text same as the title',
    "keep the text's colour like my 'old' videos",
    'a cozy cabin in the snow, no text',
  ])('finds nothing dictated in: %s', (request) => {
    expect(explicitTexts(request)).toEqual([]);
  });
});

describe('fieldText', () => {
  it("reads the composer's line, also with a style after it", () => {
    expect(
      fieldText('Docker\nText on the thumbnail: "WHICH ONE?"\nStyle: bold.'),
    ).toBe('WHICH ONE?');
  });

  it('does not guess where a text with its own quotes ends', () => {
    expect(fieldText('Text on the thumbnail: "THE "BEST" DEAL"')).toBeNull();
    expect(fieldText('write "HI"')).toBeNull();
  });
});

describe('shortTitle', () => {
  it.each([
    [
      `a video with title "This wasn't the plan" and 2026-2027`,
      "This wasn't the plan",
    ],
    ['a video called “Why I left”', 'Why I left'],
    ['title: "Scaling Postgres", dark', 'Scaling Postgres'],
    ['for topic "Lets design Netflix from first principles"', null],
    ['smaller subtitle "learn it"', null],
    ['title text "TENGO 7 ROBOTS"', null],
    ['my "best" recipe', null],
  ])('%s', (request, title) => {
    expect(shortTitle(request)).toBe(title);
  });
});

describe('lostNegation', () => {
  it.each([
    ['THE PLAN!', "This wasn't the plan", 'wasnt'],
    ['PLANS', 'this wasn’t the plan', 'wasnt'],
    ['USE REACT', "Why I don't use React anymore", 'dont'],
    ["WASN'T THE PLAN", "This wasn't the plan", null],
    ['ROBOTS', 'dark theme, no people, robots building cars', null],
    ['DOCKER', 'Docker course, do not use red', null],
    ['5AM FOR 30 DAYS', 'I tried waking up at 5am for 30 days', null],
  ])('%s from %s', (headline, request, lost) => {
    expect(lostNegation(headline, request)).toBe(lost);
  });
});

describe('sameText and isVerbatim', () => {
  it('ignore letter case, spacing and quote style, not words', () => {
    expect(sameText('Don’t  stop', "DON'T STOP")).toBe(true);
    expect(sameText('WHICH ONE', 'WHICH ONE?')).toBe(false);
    expect(isVerbatim('el secreto', 'abajo «El secreto de mi abuela»')).toBe(
      true,
    );
    expect(isVerbatim('un secreto', 'abajo «El secreto»')).toBe(false);
    expect(isVerbatim(' ', 'anything')).toBe(false);
  });
});
