import { describe, expect, it } from 'vitest';
import { findYoutubeLink, youtubeId } from './youtube';
import {
  composePrompt,
  composeVideoPrompt,
  thumbnailWords,
} from '@/components/studio/presets';
import { fieldText } from '@/server/prompts/textOrigin';

const ID = 'ew-ME0eQoDU';

describe('youtubeId', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}&t=40s`,
    `https://youtu.be/${ID}?si=abc`,
    `https://m.youtube.com/watch?app=desktop&v=${ID}`,
    `https://youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `youtu.be/${ID}`,
  ])('reads %s', (link) => expect(youtubeId(link)).toBe(ID));

  it.each([
    'https://www.youtube.com/@MrBeast',
    'https://www.youtube.com/watch?v=short',
    `https://youtube.com.evil.test/watch?v=${ID}`,
    `https://example.com/watch?v=${ID}`,
    'my video about youtube',
    '',
  ])('refuses %s', (link) => expect(youtubeId(link)).toBeNull());
});

it('keeps what was typed around the link', () => {
  expect(findYoutubeLink(`make it dark https://youtu.be/${ID} please`)).toEqual(
    { id: ID, note: 'make it dark   please' },
  );
  expect(findYoutubeLink('a video about cats')).toBeNull();
});

describe('composeVideoPrompt', () => {
  const picked = {
    brief: { title: 'I ran "daily"', summary: 'A month of running.' },
    idea: { hook: '30 DAYS LATER', concept: 'Worn running shoes at dawn.' },
    note: '',
    withFace: false,
  };

  it('draws the picked words, quotes and all, as the thumbnail text', () => {
    const words = thumbnailWords('Why  "Netflix" won');
    const prompt = composePrompt(composeVideoPrompt(picked), words);
    expect(fieldText(prompt)).toBe('Why ‘Netflix’ won');
    expect(prompt).not.toContain('attached photo');
  });

  it('asks for the user when they picked a photo', () => {
    expect(composeVideoPrompt({ ...picked, withFace: true })).toContain(
      'Show me, the person in the attached photo',
    );
  });
});
