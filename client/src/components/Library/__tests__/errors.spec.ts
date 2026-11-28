import en from '../../../locales/en/translation.json';
import { libraryErrorCode, libraryErrorKey } from '../errors';

describe('libraryErrorKey', () => {
  it('maps quota_exceeded to the localizable quota message', () => {
    const error = {
      response: {
        data: {
          error: {
            message: 'Your daily AI cost limit has been reached',
            type: 'quota_exceeded',
            code: 'quota_exceeded',
          },
        },
      },
    };
    expect(libraryErrorCode(error)).toBe('quota_exceeded');
    expect(libraryErrorKey(error, 'com_library_summary_error')).toBe('com_library_quota_exceeded');
  });

  it('resolves the quota message from the English locale', () => {
    expect(en.com_library_quota_exceeded).toBe(
      'The AI cost limit has been reached. Please try again later.',
    );
  });

  it('falls back for unknown codes', () => {
    const error = { response: { data: { error: { code: 'something_else' } } } };
    expect(libraryErrorKey(error, 'com_library_summary_error')).toBe('com_library_summary_error');
  });
});
