import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import User from '../src/models/User.js';
import {
  forgotPassword,
  login,
  register,
  resetPassword,
  verifyEmail,
  verifyLoginOtp,
} from '../src/controllers/auth.controller.js';
import { authenticate } from '../src/middleware/auth.middleware.js';
import emailService from '../src/services/email.service.js';
import { generateToken } from '../src/utils/token.js';
import { RevokedToken } from '../src/models/RevokedToken.js';

// Authorization consults the durable revocation store, so tests stub it as empty.
function withEmptyRevocationStore() {
  const original = RevokedToken.findOne;
  RevokedToken.findOne = () => ({
    select() { return this; },
    async lean() { return null; },
  });
  return () => { RevokedToken.findOne = original; };
}

function createMockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('Auth Security & Session Revocation', () => {
  test('forgotPassword dispatches reset email without exposing resetToken in HTTP response', async () => {
    const originalFindOne = User.findOne;
    const sent = [];
    emailService.setTransport({
      async sendMail(mail) {
        sent.push(mail);
        return { messageId: 'ok' };
      },
    });

    const mockUser = {
      email: 'alice@example.com',
      resetPasswordToken: null,
      resetPasswordExpires: null,
      async save() {},
    };

    try {
      User.findOne = async ({ email }) => (email === 'alice@example.com' ? mockUser : null);

      const resKnown = createMockRes();
      await forgotPassword({ body: { email: 'alice@example.com' } }, resKnown, (e) => { throw e; });

      const resUnknown = createMockRes();
      await forgotPassword({ body: { email: 'nobody@example.com' } }, resUnknown, (e) => { throw e; });

      assert.equal(resKnown.statusCode, 200);
      assert.equal(resUnknown.statusCode, 200);
      assert.equal(resKnown.body.resetToken, undefined);
      assert.equal(resKnown.body.message, resUnknown.body.message);
      assert.equal(sent.length, 1);
      assert.ok(mockUser.resetPasswordToken);
    } finally {
      User.findOne = originalFindOne;
      emailService.setTransport(null);
    }
  });

  test('login returns 401 on bad password even when account is suspended, and 403 on valid password', async () => {
    const originalFindOne = User.findOne;
    const suspendedUser = {
      _id: 'user-susp',
      email: 'susp@example.com',
      role: 'user',
      isSuspended: true,
      tokenVersion: 0,
      async comparePassword(pw) {
        return pw === 'correct-password';
      },
      toJSON() {
        return { _id: this._id, email: this.email };
      },
    };

    try {
      User.findOne = async () => suspendedUser;

      const badRes = createMockRes();
      await login({ body: { email: 'susp@example.com', password: 'wrong' } }, badRes, (e) => { throw e; });
      assert.equal(badRes.statusCode, 401);

      const goodRes = createMockRes();
      await login({ body: { email: 'susp@example.com', password: 'correct-password' } }, goodRes, (e) => { throw e; });
      assert.equal(goodRes.statusCode, 403);
    } finally {
      User.findOne = originalFindOne;
    }
  });

  test('resetPassword increments tokenVersion and disconnects active user sockets', async () => {
    const originalFindOne = User.findOne;
    const originalHashPassword = User.hashPassword;
    let disconnectedRoom = null;

    const mockUser = {
      _id: 'user-reset',
      tokenVersion: 2,
      passwordHash: 'old',
      resetPasswordToken: 'hash',
      resetPasswordExpires: new Date(Date.now() + 10000),
      async save() {},
    };

    try {
      User.findOne = async () => mockUser;
      User.hashPassword = async () => 'new-hash';

      const req = {
        body: { token: 'plain-token', newPassword: 'newpassword123' },
        app: {
          get(key) {
            if (key !== 'io') return null;
            return {
              in(room) {
                disconnectedRoom = room;
                return { disconnectSockets() {} };
              },
            };
          },
        },
      };

      const res = createMockRes();
      await resetPassword(req, res, (e) => { throw e; });

      assert.equal(res.statusCode, 200);
      assert.equal(mockUser.tokenVersion, 3);
      assert.equal(mockUser.resetPasswordToken, null);
      assert.equal(disconnectedRoom, 'user:user-reset');
    } finally {
      User.findOne = originalFindOne;
      User.hashPassword = originalHashPassword;
    }
  });

  test('authenticate rejects JWT when user tokenVersion has incremented', async () => {
    const originalFindById = User.findById;
    const restoreRevocation = withEmptyRevocationStore();
    const staleToken = generateToken({
      _id: 'user-tv',
      email: 'tv@example.com',
      role: 'user',
      tokenVersion: 0,
    });

    try {
      User.findById = async () => ({
        _id: 'user-tv',
        email: 'tv@example.com',
        role: 'user',
        isSuspended: false,
        tokenVersion: 1,
      });

      const req = { headers: { authorization: `Bearer ${staleToken}` } };
      const res = createMockRes();
      let nextCalled = false;

      await authenticate(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 401);
    } finally {
      User.findById = originalFindById;
      restoreRevocation();
    }
  });

  test('authenticate rejects a revoked token and fails closed when revocation cannot be checked', async () => {
    const originalFindById = User.findById;
    const originalRevokedFind = RevokedToken.findOne;
    const token = generateToken({
      _id: 'user-rev',
      email: 'rev@example.com',
      role: 'user',
      tokenVersion: 0,
    });

    try {
      User.findById = async () => ({
        _id: 'user-rev',
        email: 'rev@example.com',
        role: 'user',
        isSuspended: false,
        tokenVersion: 0,
      });

      RevokedToken.findOne = () => ({
        select() { return this; },
        async lean() { return { _id: 'revoked' }; },
      });

      const revokedRes = createMockRes();
      let revokedNextCalled = false;
      await authenticate(
        { headers: { authorization: `Bearer ${token}` } },
        revokedRes,
        () => { revokedNextCalled = true; }
      );
      assert.equal(revokedNextCalled, false);
      assert.equal(revokedRes.statusCode, 401);

      RevokedToken.findOne = () => ({
        select() { return this; },
        async lean() { throw new Error('revocation store unavailable'); },
      });

      const failedRes = createMockRes();
      let failedNextCalled = false;
      await authenticate(
        { headers: { authorization: `Bearer ${token}` } },
        failedRes,
        () => { failedNextCalled = true; }
      );
      assert.equal(failedNextCalled, false);
      assert.equal(failedRes.statusCode, 503);
    } finally {
      User.findById = originalFindById;
      RevokedToken.findOne = originalRevokedFind;
    }
  });

  test('register requires email verification before issuing JWT and verifyEmail activates account', async () => {
    const originalFindOne = User.findOne;
    const originalCreate = User.create;
    const originalHashPassword = User.hashPassword;
    const sent = [];
    let createdUser = null;

    emailService.setTransport({
      async sendMail(mail) {
        sent.push(mail);
        return { messageId: 'verify-1' };
      },
    });

    try {
      User.findOne = async () => createdUser;
      User.hashPassword = async () => 'hashed-pw';
      User.create = async (doc) => {
        createdUser = {
          ...doc,
          _id: 'user-new-1',
          async save() {},
          toJSON() {
            return { _id: this._id, email: this.email, isEmailVerified: this.isEmailVerified };
          },
        };
        return createdUser;
      };

      const regRes = createMockRes();
      await register(
        { body: { email: 'newuser@example.com', password: 'password123', displayName: 'New User' } },
        regRes,
        (e) => { throw e; }
      );

      assert.equal(regRes.statusCode, 201);
      assert.equal(regRes.body.requiresVerification, true);
      assert.equal(regRes.body.token, undefined);
      assert.equal(sent.length, 1);

      const otpMatch = sent[0].text.match(/\b(\d{6})\b/);
      assert.ok(otpMatch, 'Verification email should contain 6-digit OTP');

      const badVerifyRes = createMockRes();
      await verifyEmail(
        { body: { email: 'newuser@example.com', otp: '000000' } },
        badVerifyRes,
        (e) => { throw e; }
      );
      assert.equal(badVerifyRes.statusCode, 400);

      const goodVerifyRes = createMockRes();
      await verifyEmail(
        { body: { email: 'newuser@example.com', otp: otpMatch[1] } },
        goodVerifyRes,
        (e) => { throw e; }
      );
      assert.equal(goodVerifyRes.statusCode, 200);
      assert.ok(goodVerifyRes.body.token);
      assert.equal(createdUser.isEmailVerified, true);
    } finally {
      User.findOne = originalFindOne;
      User.create = originalCreate;
      User.hashPassword = originalHashPassword;
      emailService.setTransport(null);
    }
  });

  test('login dispatches 6-digit OTP for verified users and verifyLoginOtp issues JWT', async () => {
    const originalFindOne = User.findOne;
    const sent = [];

    emailService.setTransport({
      async sendMail(mail) {
        sent.push(mail);
        return { messageId: 'login-otp-1' };
      },
    });

    const verifiedUser = {
      _id: 'user-verified',
      email: 'verified@example.com',
      role: 'user',
      isSuspended: false,
      isEmailVerified: true,
      tokenVersion: 0,
      loginOtpHash: null,
      loginOtpExpires: null,
      otpAttempts: 0,
      async comparePassword(pw) {
        return pw === 'correct-password';
      },
      async save() {},
      toJSON() {
        return { _id: this._id, email: this.email, role: this.role };
      },
    };

    try {
      User.findOne = async () => verifiedUser;

      const loginRes = createMockRes();
      await login(
        { body: { email: 'verified@example.com', password: 'correct-password' } },
        loginRes,
        (e) => { throw e; }
      );

      assert.equal(loginRes.statusCode, 200);
      assert.equal(loginRes.body.requiresOtp, true);
      assert.equal(loginRes.body.token, undefined);
      assert.equal(sent.length, 1);

      const otpMatch = sent[0].text.match(/\b(\d{6})\b/);
      assert.ok(otpMatch, 'Login OTP email should contain 6-digit OTP');

      const badOtpRes = createMockRes();
      await verifyLoginOtp(
        { body: { email: 'verified@example.com', otp: '111111' } },
        badOtpRes,
        (e) => { throw e; }
      );
      assert.equal(badOtpRes.statusCode, 401);

      const goodOtpRes = createMockRes();
      await verifyLoginOtp(
        { body: { email: 'verified@example.com', otp: otpMatch[1] } },
        goodOtpRes,
        (e) => { throw e; }
      );
      assert.equal(goodOtpRes.statusCode, 200);
      assert.ok(goodOtpRes.body.token);
      assert.equal(verifiedUser.loginOtpHash, null);
    } finally {
      User.findOne = originalFindOne;
      emailService.setTransport(null);
    }
  });

  test('resetPassword clears pending login and verification OTP state', async () => {
    const originalFindOne = User.findOne;
    const originalHashPassword = User.hashPassword;

    const targetUser = {
      _id: 'user-reset-otp-1',
      passwordHash: 'old-hash',
      tokenVersion: 1,
      resetPasswordTokenHash: 'token-hash',
      resetPasswordExpires: new Date(Date.now() + 60_000),
      loginOtpHash: 'pending-login-otp',
      loginOtpExpires: new Date(Date.now() + 60_000),
      emailVerificationOtpHash: 'pending-verify-otp',
      emailVerificationOtpExpires: new Date(Date.now() + 60_000),
      otpAttempts: 4,
      async save() {},
    };

    try {
      User.findOne = async () => targetUser;
      User.hashPassword = async () => 'new-hash';

      const res = createMockRes();
      await resetPassword(
        { body: { token: 'valid-reset-token', newPassword: 'newpassword123' } },
        res,
        (e) => { throw e; }
      );

      assert.equal(res.statusCode, 200);
      assert.equal(targetUser.loginOtpHash, null);
      assert.equal(targetUser.loginOtpExpires, null);
      assert.equal(targetUser.emailVerificationOtpHash, null);
      assert.equal(targetUser.emailVerificationOtpExpires, null);
      assert.equal(targetUser.otpAttempts, 0);
    } finally {
      User.findOne = originalFindOne;
      User.hashPassword = originalHashPassword;
    }
  });
});
