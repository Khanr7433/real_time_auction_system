import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import config from '../src/config/index.js';
import { RevokedToken } from '../src/models/RevokedToken.js';
import {
  generateToken,
  verifyToken,
  revokeToken,
  isTokenRevoked,
  tokenDigest,
  resolveTokenExpiry,
} from '../src/utils/token.js';

function mockRevocationStore() {
  const records = new Map();
  const originalUpdateOne = RevokedToken.updateOne;
  const originalFindOne = RevokedToken.findOne;

  RevokedToken.updateOne = async (filter, update) => {
    if (!records.has(filter.tokenDigest)) {
      records.set(filter.tokenDigest, update.$setOnInsert);
    }
    return { acknowledged: true };
  };

  RevokedToken.findOne = (filter) => ({
    select() { return this; },
    async lean() {
      const record = records.get(filter.tokenDigest);
      if (!record) return null;
      if (filter.expiresAt && record.expiresAt.getTime() <= Date.now()) return null;
      return { _id: 'revoked' };
    },
  });

  return {
    records,
    restore() {
      RevokedToken.updateOne = originalUpdateOne;
      RevokedToken.findOne = originalFindOne;
    },
  };
}

describe('Token Utilities & Durable Revocation', () => {
  test('generateToken embeds id, email, role, and tokenVersion', () => {
    const token = generateToken({
      _id: 'user-1',
      email: 'alice@example.com',
      role: 'admin',
      tokenVersion: 3,
    });

    const decoded = verifyToken(token);
    assert.equal(decoded.id, 'user-1');
    assert.equal(decoded.email, 'alice@example.com');
    assert.equal(decoded.role, 'admin');
    assert.equal(decoded.tokenVersion, 3);
  });

  test('revoked tokens are rejected by a separate verifier instance', async () => {
    const store = mockRevocationStore();

    try {
      const token = generateToken({
        _id: 'user-2',
        email: 'bob@example.com',
        role: 'user',
        tokenVersion: 0,
      });

      assert.equal(await isTokenRevoked(token), false);
      await revokeToken(token);

      // A second module instance shares only the database store, not process memory.
      const independent = await import(`../src/utils/token.js?instance=${Date.now()}`);
      assert.equal(await independent.isTokenRevoked(token), true);
    } finally {
      store.restore();
    }
  });

  test('revocation keeps other sessions valid and ignores already expired tokens', async () => {
    const store = mockRevocationStore();

    try {
      const loggedOut = jwt.sign(
        { id: 'user-3', email: 'carol@example.com', role: 'user', tokenVersion: 0, iat: Math.floor(Date.now() / 1000) - 120, exp: Math.floor(Date.now() / 1000) + 3600 },
        config.jwtSecret
      );
      const otherSession = jwt.sign(
        { id: 'user-3', email: 'carol@example.com', role: 'user', tokenVersion: 0, iat: Math.floor(Date.now() / 1000) - 60, exp: Math.floor(Date.now() / 1000) + 3600 },
        config.jwtSecret
      );
      assert.notEqual(loggedOut, otherSession);

      await revokeToken(loggedOut);

      assert.equal(await isTokenRevoked(loggedOut), true);
      assert.equal(await isTokenRevoked(otherSession), false);

      const expiredToken = jwt.sign(
        { id: 'user-3', exp: Math.floor(Date.now() / 1000) - 60 },
        config.jwtSecret
      );
      assert.equal(await revokeToken(expiredToken), null);
      assert.equal(store.records.size, 1);
    } finally {
      store.restore();
    }
  });

  test('revocation lookup ignores records past their expiry', async () => {
    const store = mockRevocationStore();

    try {
      const token = generateToken({
        _id: 'user-4',
        email: 'dave@example.com',
        role: 'user',
        tokenVersion: 0,
      });
      await revokeToken(token);

      for (const record of store.records.values()) {
        record.expiresAt = new Date(Date.now() - 1000);
      }

      assert.equal(await isTokenRevoked(token), false);
    } finally {
      store.restore();
    }
  });

  test('revocation model declares unique digest and TTL expiry indexes', () => {
    const paths = RevokedToken.schema.paths;
    assert.equal(paths.tokenDigest.options.unique, true);
    assert.ok(paths.expiresAt);

    const ttlIndex = RevokedToken.schema
      .indexes()
      .find(([fields]) => fields.expiresAt === 1);
    assert.ok(ttlIndex, 'expiresAt TTL index should be declared');
    assert.equal(ttlIndex[1].expireAfterSeconds, 0);
  });
});
