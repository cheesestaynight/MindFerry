const {
  isSyncableVideoItem,
  skyloomPseudoUrl,
  videoMediaPath,
  buildSkyloomText,
  mapRunItemToDocument,
  parseSkyloomHistory,
  formatCostMicro,
} = require('../skyloomMap');

const RUN_ID = '2026-10-17T06-28-31-123Z';
const run = {
  id: RUN_ID,
  createdAt: '2026-10-17T06:28:31.123Z',
  count: 3,
  okCount: 2,
  spentMicro: 1260000,
  cancelled: false,
};
const item = {
  idea: 'A cat astronaut floats past a neon space station',
  ok: true,
  provider: 'Kling v3 Standard',
  costMicro: 420000,
  file: 'videos/001.mp4',
};

describe('isSyncableVideoItem', () => {
  it('syncs a finished video clip', () => {
    expect(isSyncableVideoItem(item)).toBe(true);
  });

  it('skips a failed render', () => {
    expect(isSyncableVideoItem({ ...item, ok: false })).toBe(false);
  });

  it('skips image-mode batches', () => {
    expect(isSyncableVideoItem({ ...item, file: 'images/001.jpg' })).toBe(false);
  });

  it('skips items with no file', () => {
    const { file: _file, ...noFile } = item;
    expect(isSyncableVideoItem(noFile)).toBe(false);
  });

  it('skips unexpected video extensions', () => {
    expect(isSyncableVideoItem({ ...item, file: 'videos/001.avi' })).toBe(false);
  });
});

describe('skyloomPseudoUrl / videoMediaPath', () => {
  it('identifies one clip with a stable pseudo-URL', () => {
    expect(skyloomPseudoUrl(RUN_ID, 'videos/001.mp4')).toBe(
      'skyloom://' + RUN_ID + '/videos/001.mp4',
    );
  });

  it('scopes the disk path to the owner', () => {
    expect(videoMediaPath('user-1', RUN_ID, 'videos/001.mp4')).toBe(
      'user-1/' + RUN_ID + '/videos/001.mp4',
    );
  });
});

describe('formatCostMicro', () => {
  it('formats a 5s Kling clip', () => {
    expect(formatCostMicro(420000)).toBe('$0.42');
  });

  it('keeps four decimals under a cent', () => {
    expect(formatCostMicro(500)).toBe('$0.0005');
  });

  it('returns undefined without a cost', () => {
    expect(formatCostMicro(undefined)).toBeUndefined();
  });
});

describe('buildSkyloomText', () => {
  it('lists the idea first, then one metadata line per known fact', () => {
    const text = buildSkyloomText(run, item);
    expect(text.split('\n')).toEqual([
      'Idea: A cat astronaut floats past a neon space station',
      'Provider: Kling v3 Standard',
      'Cost: $0.42',
      'Skyloom run: ' + RUN_ID,
      'Created: 2026-10-17T06:28:31.123Z',
      'Batch: 3 clips, 2 ok, spent $1.26',
      'Clip: videos/001.mp4',
    ]);
  });

  it('omits lines for facts it does not have', () => {
    const text = buildSkyloomText({ id: RUN_ID }, { idea: 'Sunrise over the bay', ok: true });
    expect(text).toBe('Idea: Sunrise over the bay\nSkyloom run: ' + RUN_ID);
  });
});

describe('mapRunItemToDocument', () => {
  const userId = '507f1f77bcf86cd799439011';

  it('maps one clip to one video document', () => {
    const doc = mapRunItemToDocument(run, item, userId);
    expect(doc.kind).toBe('video');
    expect(doc.title).toBe(item.idea);
    expect(doc.urlKey).toBe('skyloom://' + RUN_ID + '/videos/001.mp4');
    expect(doc.normalizedUrl).toBe(doc.urlKey);
    expect(doc.tags).toEqual(['skyloom']);
    expect(doc.source.provider).toBe('skyloom');
    expect(doc.source.externalId).toBe(RUN_ID + '/videos/001.mp4');
    expect(doc.source.collection).toBe(RUN_ID);
    expect(doc.source.mediaPath).toBe(userId + '/' + RUN_ID + '/videos/001.mp4');
    expect(doc.readingMinutes).toBe(1);
  });

  it('builds text that clears the 20-word Ask minimum for a normal idea', () => {
    const doc = mapRunItemToDocument(run, item, userId);
    expect(doc.wordCount).toBeGreaterThanOrEqual(20);
    expect(doc.text).toContain('Idea: ' + item.idea);
    expect(doc.text).toContain('Provider: Kling v3 Standard');
    expect(doc.text).toContain('Cost: $0.42');
    expect(doc.contentHtml).toContain('<p>Idea: ');
  });

  it('falls back to a clip title when the idea is empty', () => {
    const doc = mapRunItemToDocument(run, { ...item, idea: '' }, userId);
    expect(doc.title).toBe('Skyloom clip ' + RUN_ID + ' videos/001.mp4');
  });

  it('hashes the same clip the same way', () => {
    const a = mapRunItemToDocument(run, item, userId);
    const b = mapRunItemToDocument(run, item, userId);
    expect(a.contentHash).toBe(b.contentHash);
    const changed = mapRunItemToDocument(run, { ...item, costMicro: 430000 }, userId);
    expect(changed.contentHash).not.toBe(a.contentHash);
  });
});

describe('parseSkyloomHistory', () => {
  it('keeps valid runs newest first', () => {
    const runs = parseSkyloomHistory([
      { ...run, items: [item] },
      { ...run, id: '2026-10-18T06-28-31-123Z', items: [] },
    ]);
    expect(runs).toHaveLength(2);
    expect(runs[0].id).toBe(RUN_ID);
  });

  it('drops runs with a bad id or no items array', () => {
    const runs = parseSkyloomHistory([
      { id: '../escape', items: [item] },
      { id: RUN_ID },
      { ...run, items: [item, null, 'nope'] },
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0].items).toHaveLength(1);
  });

  it('returns an empty list for a non-array response', () => {
    expect(parseSkyloomHistory(null)).toEqual([]);
    expect(parseSkyloomHistory({})).toEqual([]);
  });
});
