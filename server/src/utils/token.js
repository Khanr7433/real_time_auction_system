import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import config from '../config/index.js';
import { RevokedToken } from '../models/RevokedToken.js';

const TOKEN_DIGEST_ALGORITHM = 'sha256';

// Digests are stored instead of raw tokens so credentials never reach the database.
const tokenDigest = (token) =>
  crypto.createHash(TOKEN_DIGEST_ALGORITHM).update(token).digest('hex');

const resolveTokenExpiry = (token) => {
  const decoded = jwt.decode(token);
  if (decoded && typeof decoded.exp === 'number') {
    return new Date(decoded.exp * 1000);
  }
  return null;
};

/**
 * Persists a revocation until the token's own JWT expiry. Already expired tokens
 * need no record because signature verification rejects them.
 */
const revokeToken = async (token) => {
  if (!token || typeof token !== 'string') return null;

  const expiresAt = resolveTokenExpiry(token);
  if (!expiresAt || expiresAt.getTime() <= Date.now()) return null;

  const digest = tokenDigest(token);
  await RevokedToken.updateOne(
    { tokenDigest: digest },
    { $setOnInsert: { tokenDigest: digest, expiresAt } },
    { upsert: true }
  );

  return expiresAt;
};

/**
 * Checks the durable revocation store. TTL deletion is asynchronous, so the
 * expiry predicate is part of correctness, not just an index optimization.
 */
const isTokenRevoked = async (token) => {
  if (!token || typeof token !== 'string') return false;

  const record = await RevokedToken.findOne({
    tokenDigest: tokenDigest(token),
    expiresAt: { $gt: new Date() },
  })
    .select('_id')
    .lean();

  return Boolean(record);
};

const generateToken = (user) => {
  return jwt.sign(
    {
      id: user._id.toString(),
      email: user.email,
      role: user.role,
      tokenVersion: typeof user.tokenVersion === 'number' ? user.tokenVersion : 0,
    },
    config.jwtSecret,
    {
      expiresIn: config.jwtExpiry,
    }
  );
};

const verifyToken = (token) => jwt.verify(token, config.jwtSecret);

export {
  generateToken,
  verifyToken,
  revokeToken,
  isTokenRevoked,
  tokenDigest,
  resolveTokenExpiry,
  revokeToken as invalidateToken,
  isTokenRevoked as isTokenInvalidated,
};
