import { validateEstimateInput, validateQueueInput } from '../src/validate';

const base = {
  ideas: ['a cat cafe at sunset'],
  durationSec: 5,
  aspect: '9:16',
  resolution: '720p',
  mode: 'video',
  expandWithText: false,
  strategy: 'cheapest',
};

describe('validateEstimateInput', () => {
  test('accepts a minimal valid request with defaults', () => {
    const result = validateEstimateInput({ ideas: ['x'], durationSec: 5 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.estimate.aspect).toBe('9:16');
      expect(result.estimate.resolution).toBe('720p');
      expect(result.estimate.mode).toBe('video');
      expect(result.estimate.strategy).toBe('cheapest');
      expect(result.estimate.expandWithText).toBe(false);
    }
  });

  test('rejects zero ideas', () => {
    const result = validateEstimateInput({ ...base, ideas: [] });
    expect(result.ok).toBe(false);
  });

  test('rejects more than 100 ideas (chat cap, Skyloom allows 500)', () => {
    const ideas = Array.from({ length: 101 }, (_, i) => `idea ${i}`);
    const result = validateEstimateInput({ ...base, ideas });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SKYLOOM_VALIDATION');
    }
  });

  test('accepts exactly 100 ideas', () => {
    const ideas = Array.from({ length: 100 }, (_, i) => `idea ${i}`);
    expect(validateEstimateInput({ ...base, ideas }).ok).toBe(true);
  });

  test('rejects an idea over 2000 chars', () => {
    const result = validateEstimateInput({ ...base, ideas: ['x'.repeat(2001)] });
    expect(result.ok).toBe(false);
  });

  test('rejects a non-integer or out-of-range duration', () => {
    expect(validateEstimateInput({ ...base, durationSec: 0 }).ok).toBe(false);
    expect(validateEstimateInput({ ...base, durationSec: 121 }).ok).toBe(false);
    expect(validateEstimateInput({ ...base, durationSec: 5.5 }).ok).toBe(false);
  });

  test('rejects an unknown aspect, resolution, mode, or strategy', () => {
    expect(validateEstimateInput({ ...base, aspect: '4:3' }).ok).toBe(false);
    expect(validateEstimateInput({ ...base, resolution: '4k' }).ok).toBe(false);
    expect(validateEstimateInput({ ...base, mode: 'audio' }).ok).toBe(false);
    expect(validateEstimateInput({ ...base, strategy: 'fastest' }).ok).toBe(false);
  });
});

describe('validateQueueInput', () => {
  const queue = { ...base, budgetUsd: 5, confirmEstimateUsd: 0.84 };

  test('accepts a valid queue request', () => {
    const result = validateQueueInput(queue);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.batch.budgetUsd).toBe(5);
      expect(result.confirmEstimateUsd).toBe(0.84);
    }
  });

  test('rejects a missing, zero, or negative budgetUsd', () => {
    const { budgetUsd: _b, ...noBudget } = queue;
    expect(validateQueueInput(noBudget).ok).toBe(false);
    expect(validateQueueInput({ ...queue, budgetUsd: 0 }).ok).toBe(false);
    expect(validateQueueInput({ ...queue, budgetUsd: -1 }).ok).toBe(false);
  });

  test('rejects a budget over $100,000 (Skyloom limit)', () => {
    expect(validateQueueInput({ ...queue, budgetUsd: 100001 }).ok).toBe(false);
  });

  test('rejects a missing confirmEstimateUsd', () => {
    const { confirmEstimateUsd: _c, ...noConfirm } = queue;
    expect(validateQueueInput(noConfirm).ok).toBe(false);
  });
});
