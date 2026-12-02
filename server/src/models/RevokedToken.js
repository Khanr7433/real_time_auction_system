import mongoose from 'mongoose';

const revokedTokenSchema = new mongoose.Schema(
  {
    // SHA-256 digest of the complete bearer token; the raw token is never stored.
    tokenDigest: {
      type: String,
      required: [true, 'Token digest is required'],
      unique: true,
    },
    // Mirrors the JWT expiry so authorization can filter without waiting for TTL cleanup.
    expiresAt: {
      type: Date,
      required: [true, 'Expiry timestamp is required'],
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// TTL deletion is asynchronous, so reads must still compare expiresAt to now.
revokedTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RevokedToken = mongoose.model('RevokedToken', revokedTokenSchema);
export default RevokedToken;
