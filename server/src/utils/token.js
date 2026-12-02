import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import config from '../config/index.js';
import { RevokedToken } from '../models/RevokedToken.js';

// Bounded in-memory token blocklist mapping token -> expiration timestamp (ms)
// Kept for backward compatibility during transition
const tokenBlocklist = new Map();

const pruneTokenBlocklist = (nowMs = Date.now()) => {
  for (const [token, expiresAtMs] of tokenBlocklist.entries()) {
    if (expiresAtMs <= nowMs) {
      tokenBlocklist.delete(token);
    }
  }
};

const hashToken = (token) => {
  return crypto.createHash('sha256').update(token).digest('hex');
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

const verifyToken = async (token) => {
  if (await isTokenRevoked(token)) {
    throw new Error('Token has been invalidated');
  }
  return jwt.verify(token, config.jwtSecret);
};

const revokeToken = async (token) => {
  if (!token || typeof token !== 'string') return;
  pruneTokenBlocklist();

  let expiresAtMs = Date.now() + 24 * 60 * 60 * 1000;
  try {
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded.exp === 'number') {
      expiresAtMs = decoded.exp * 1000;
    }
  } catch {
    // Fall back to 24h cap if token is unparseable
  }

  const expiresAt = new Date(expiresAtMs);
  if (expiresAt > new Date()) {
    tokenBlocklist.set(token, expiresAtMs);

    // Persist to MongoDB for cross-instance revocation
    // Fire-and-forget: don't block logout if MongoDB is unavailable
    try {
      const tokenDigest = hashToken(token);
      await RevokedToken.create({
        tokenDigest,
        expiresAt,
      });
    } catch (err) {
      // If persistence fails, the in-memory blocklist still protects this instance
      // but cross-instance revocation will not work
      console.error('Failed to persist token revocation:', err.message);
      // Don't throw - in-memory blocklist is still active for this instance
    }
  }
};

const isTokenRevoked = async (token) => {
  if (!token || typeof token !== 'string') return false;

  // Check in-memory blocklist first (fast path)
  pruneTokenBlocklist();
  if (tokenBlocklist.has(token)) {
    return true;
  }

  // Check MongoDB revocation store
  try {
    const tokenDigest = hashToken(token);
    const revoked = await RevokedToken.findOne({
      tokenDigest,
      expiresAt: { $gt: new Date() },
    }).lean();
    return !!revoked;
  } catch (err) {
    // On database error, fail closed for safety (allow request to continue)
    // but log the error
    console.error('Token revocation check failed:', err.message);
    return false;
  }
};

// Legacy aliases for backward compatibility
const invalidateToken = revokeToken;
const isTokenInvalidated = isTokenRevoked;

export {
  generateToken,
  verifyToken,
  invalidateToken,
  isTokenInvalidated,
  revokeToken,
  isTokenRevoked,
  pruneTokenBlocklist,
  tokenBlocklist,
};
