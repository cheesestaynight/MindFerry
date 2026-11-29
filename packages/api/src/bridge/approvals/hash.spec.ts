import { proposalHash } from './hash';

describe('proposalHash', () => {
  it('is the same for the same role and content', () => {
    expect(proposalHash('role-1', 'Draft the listing.')).toBe(
      proposalHash('role-1', 'Draft the listing.'),
    );
    expect(proposalHash('role-1', 'Draft the listing.')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when the role or the content changes', () => {
    const base = proposalHash('role-1', 'Draft the listing.');
    expect(proposalHash('role-2', 'Draft the listing.')).not.toBe(base);
    expect(proposalHash('role-1', 'Draft the listing!')).not.toBe(base);
  });
});
