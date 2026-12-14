import { expect, it } from 'vitest';
import { parsePreferences } from '@/server/prompts/preferences';

it('keeps every known pick of a multiple question and one of the others', () => {
  const { lines } = parsePreferences('youtube', {
    thumbnailStyle: ['face', 'product', 'made-up'],
    audience: ['teens'],
    colorScheme: ['dark', 'minimal'],
  });
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('Dark & Moody');
  expect(lines[0]).not.toContain('Minimal');
  expect(lines[1]).toMatch(/A face .* and An object .*together/);
  expect(lines[1]).not.toContain('made-up');
  expect(lines[2]).not.toContain('together');
});
