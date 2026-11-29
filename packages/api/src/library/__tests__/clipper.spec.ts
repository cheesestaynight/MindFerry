import {
  buildClipperBookmarklet,
  CLIPPER_API_KEY_PLACEHOLDER,
  CLIPPER_DEFAULT_ORIGIN,
  CLIPPER_SOURCE,
} from '../clipper';

const KEY = 'sk-testkey000000000000000000000000';

describe('buildClipperBookmarklet', () => {
  it('builds a javascript: URL that posts the current page to /clip', () => {
    const url = buildClipperBookmarklet({ apiKey: KEY });
    expect(url.startsWith('javascript:')).toBe(true);
    const source = decodeURIComponent(url.slice('javascript:'.length));
    expect(source).toContain(`var origin = '${CLIPPER_DEFAULT_ORIGIN}';`);
    expect(source).toContain(`origin + '/api/library/clip'`);
    expect(source).toContain(`'Bearer ' + apiKey`);
    expect(source).toContain(`body: JSON.stringify({ url: location.href })`);
    expect(source).toContain(`method: 'POST'`);
    expect(source).toContain(`var apiKey = '${KEY}';`);
    // The placeholder survives only inside the runtime guard that warns when
    // the key was never pasted in; the assignment itself carries the real key.
    expect(source).toContain(`apiKey === '${CLIPPER_API_KEY_PLACEHOLDER}'`);
  });

  it('opens the saved document on success and alerts with the page URL on failure', () => {
    const source = decodeURIComponent(
      buildClipperBookmarklet({ apiKey: KEY }).slice('javascript:'.length),
    );
    expect(source).toContain(`tab.location.href = origin + '/library/' + body.document.id`);
    expect(source).toContain(`alert('MindFerry clip failed: ' + err.message`);
    expect(source).toContain(`location.href`);
  });

  it('opens the tab synchronously so popup blockers allow it', () => {
    const source = decodeURIComponent(
      buildClipperBookmarklet({ apiKey: KEY }).slice('javascript:'.length),
    );
    expect(source).toContain(`window.open('about:blank', '_blank')`);
  });

  it('honours an explicit origin for another deployment', () => {
    const url = buildClipperBookmarklet({ origin: 'https://staging.example.test', apiKey: KEY });
    const source = decodeURIComponent(url.slice('javascript:'.length));
    expect(source).toContain(`var origin = 'https://staging.example.test';`);
    expect(source).toContain(`origin + '/api/library/clip'`);
  });

  it('refuses an empty key and a non-http origin', () => {
    expect(() => buildClipperBookmarklet({ apiKey: '' })).toThrow('needs an API key');
    expect(() => buildClipperBookmarklet({ apiKey: '   ' })).toThrow('needs an API key');
    expect(() => buildClipperBookmarklet({ origin: 'mindferry.boetha.com', apiKey: KEY })).toThrow(
      'http(s) URL',
    );
    expect(() =>
      buildClipperBookmarklet({ origin: 'https://mindferry.boetha.com/library', apiKey: KEY }),
    ).toThrow('http(s) URL');
  });

  it('warns in the bookmarklet itself when the key was never pasted in', () => {
    expect(CLIPPER_SOURCE).toContain(CLIPPER_API_KEY_PLACEHOLDER);
    expect(CLIPPER_SOURCE).toContain('paste your API key into the bookmark first');
  });

  it('carries no real credential in the template', () => {
    expect(CLIPPER_SOURCE).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(CLIPPER_SOURCE).not.toContain('Bearer sk-');
  });
});
