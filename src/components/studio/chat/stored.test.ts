import { expect, it } from 'vitest';
import { chatTitle, fromStored, toStored } from './stored';
import type { Turn } from './types';

const settings = {} as never;
const photo = { id: 'p', previewUrl: 'blob:x', file: {} as File };

it('keeps uploaded photos by URL and drops ones still on this device', () => {
  const uploaded = { ...photo, id: 'q', url: 'https://cdn.test/me.jpg' };
  const turns: Turn[] = [
    { id: '1', role: 'user', text: 'hi', attachments: [photo, uploaded] },
    {
      id: '2',
      role: 'questions',
      state: 'asking',
      request: { text: 'hi', attachments: [uploaded], settings },
    },
  ];
  const kept = [{ id: 'q', url: uploaded.url, previewUrl: uploaded.url }];
  expect(toStored(turns)).toMatchObject([
    { attachments: kept },
    { request: { attachments: kept } },
  ]);
  expect(JSON.stringify(toStored(turns))).not.toContain('blob:');
});

it('offers to read a video again when its reading was cut off', () => {
  const [turn] = fromStored([
    {
      id: '1',
      role: 'video',
      state: 'reading',
      url: '',
      note: '',
      attachments: [],
      settings,
    },
  ]);
  expect(turn).toMatchObject({ state: 'choosing', brief: { ideas: [] } });
});

it('names a chat after its video, or else its first message', () => {
  const user: Turn = {
    id: '1',
    role: 'user',
    text: `  ${'long '.repeat(40)}`,
    attachments: [],
  };
  expect(chatTitle([user])).toMatch(/^long long .*…$/);
  expect(chatTitle([user]).length).toBeLessThanOrEqual(80);
  expect(
    chatTitle([
      user,
      { id: '2', role: 'video', brief: { title: 'My video' } } as never,
    ]),
  ).toBe('My video');
  expect(chatTitle([])).toBe('New chat');
});
