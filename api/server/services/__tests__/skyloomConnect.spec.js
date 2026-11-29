// Verify-before-save (Fix 1) + status-verify cache (Fix 3) for Skyloom connect.
// All Skyloom HTTP is faked: the "server" below accepts only the password
// 'correct-password' and rejects anything else with 401. The live Skyloom
// server is never touched.
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { encryptV2 } = require('@librechat/data-schemas');

const {
  SkyloomConnection,
  SkyloomAudit,
  connectSkyloom,
  disconnectSkyloom,
  checkSkyloomAuthCached,
  clearStatusVerifyCache,
  STATUS_VERIFY_TTL_MS,
} = require('../skyloom');

const SKYLOOM_URL = 'https://skyloom.example.com';
const CORRECT_PASSWORD = 'correct-password';
const WRONG_PASSWORD = 'wrong-password';

function loginResponse(status, sessionValue) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: () => null,
      getSetCookie: () => (sessionValue ? [`sky_session=${sessionValue}; Path=/; HttpOnly`] : []),
    },
    json: async () => [],
  };
}

function historyResponse() {
  return {
    status: 200,
    ok: true,
    headers: { get: () => null, getSetCookie: () => [] },
    json: async () => [],
  };
}

const fetchMock = jest.fn(async (url, options) => {
  const target = String(url);
  if (target.endsWith('/api/login')) {
    const body = JSON.parse(options.body);
    if (body.password === CORRECT_PASSWORD) {
      return loginResponse(200, 'fake-session');
    }
    return loginResponse(401, null);
  }
  if (target.endsWith('/api/history')) {
    return historyResponse();
  }
  throw new Error('unexpected fetch: ' + target);
});

describe('skyloom connect verify-before-save + status cache', () => {
  let mongoServer;
  const userId = new mongoose.Types.ObjectId();
  const otherUserId = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    global.fetch = fetchMock;
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await SkyloomConnection.deleteMany({});
    await SkyloomAudit.deleteMany({});
    fetchMock.mockClear();
    clearStatusVerifyCache(userId);
    clearStatusVerifyCache(otherUserId);
  });

  describe('connectSkyloom', () => {
    it('refuses a wrong password with 401 and writes no connection doc', async () => {
      await expect(
        connectSkyloom(String(userId), {
          skyloomUrl: SKYLOOM_URL,
          skyloomUser: 'admin',
          password: WRONG_PASSWORD,
        }),
      ).rejects.toMatchObject({ code: 'SKYLOOM_AUTH_FAILED', status: 401 });

      expect(await SkyloomConnection.countDocuments({ userId })).toBe(0);
      expect(await SkyloomAudit.countDocuments({ userId })).toBe(0);
      // Exactly one login attempt: a wrong password costs one failed login.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('/api/login');
    });

    it('saves the connection only after a successful login', async () => {
      const result = await connectSkyloom(String(userId), {
        skyloomUrl: SKYLOOM_URL,
        skyloomUser: 'admin',
        password: CORRECT_PASSWORD,
      });

      expect(result).toMatchObject({
        connected: true,
        skyloomUrl: SKYLOOM_URL,
        skyloomUser: 'admin',
      });
      const doc = await SkyloomConnection.findOne({ userId }).lean();
      expect(doc).toBeTruthy();
      expect(doc.skyloomUrl).toBe(SKYLOOM_URL);
      expect(doc.passwordEnc).toBeTruthy();
      expect(doc.passwordEnc).not.toContain(CORRECT_PASSWORD);
      expect(await SkyloomAudit.countDocuments({ userId, action: 'connect' })).toBe(1);
    });
  });

  describe('checkSkyloomAuthCached', () => {
    let connection;

    beforeEach(async () => {
      await connectSkyloom(String(userId), {
        skyloomUrl: SKYLOOM_URL,
        skyloomUser: 'admin',
        password: CORRECT_PASSWORD,
      });
      connection = await SkyloomConnection.findOne({ userId }).lean();
      fetchMock.mockClear();
      clearStatusVerifyCache(userId);
    });

    it('verifies once, then reuses the cached result within the TTL', async () => {
      expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2); // login + history
      expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2); // no second login
    });

    it('re-verifies after the TTL expires', async () => {
      const realNow = Date.now();
      const nowSpy = jest.spyOn(Date, 'now');
      try {
        let fakeNow = realNow;
        nowSpy.mockImplementation(() => fakeNow);
        expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        fakeNow += STATUS_VERIFY_TTL_MS + 1000;
        expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(4);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('caches an auth-invalid result too, so a wrong password is not re-tried on every poll', async () => {
      const badConnection = await SkyloomConnection.create({
        userId: otherUserId,
        skyloomUrl: SKYLOOM_URL,
        skyloomUser: 'admin',
        passwordEnc: await encryptV2(WRONG_PASSWORD),
      });
      fetchMock.mockClear();
      expect(await checkSkyloomAuthCached(otherUserId, badConnection.toObject())).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1); // login only, no history
      expect(await checkSkyloomAuthCached(otherUserId, badConnection.toObject())).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1); // cached, no second login
    });

    it('re-verifies after disconnect clears the cache', async () => {
      // The first check seeds the cache with "valid"; disconnect must drop it.
      expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await disconnectSkyloom(String(userId));
      fetchMock.mockClear();
      expect(await checkSkyloomAuthCached(userId, connection)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2); // cache miss: logged in again
    });
  });
});
