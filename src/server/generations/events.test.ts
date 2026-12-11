import { expect, it } from 'vitest';
import { describeError } from './events';

it('includes the reason fal gives in the error body', () => {
  const err = Object.assign(new Error('Unprocessable Entity'), {
    body: { detail: [{ msg: 'Reasoning is mandatory.' }] },
  });
  expect(describeError(err)).toBe(
    'Unprocessable Entity: Reasoning is mandatory.',
  );
  expect(describeError(new Error('down'))).toBe('down');
});
