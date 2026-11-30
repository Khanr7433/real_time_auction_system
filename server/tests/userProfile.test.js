import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import User from '../src/models/User.js';
import { getProfile, updateProfile } from '../src/controllers/user.controller.js';
import { setCloudinaryUploader } from '../src/services/cloudinary.service.js';

describe('User Profile Controller', () => {
  test('getProfile returns wrapped user object including isSuspended', async () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const req = {
      user: {
        _id: 'user-123',
        email: 'bidder@example.com',
        displayName: 'Alice',
        contactInfo: '+1-555-0100',
        avatar: 'https://example.com/avatar.png',
        role: 'user',
        isSuspended: false,
        createdAt,
      },
    };

    let statusCode = null;
    let payload = null;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
    };

    let nextErr = null;
    await getProfile(req, res, (err) => {
      nextErr = err;
    });

    assert.equal(nextErr, null);
    assert.equal(statusCode, 200);
    assert.deepEqual(payload, {
      user: {
        id: 'user-123',
        email: 'bidder@example.com',
        displayName: 'Alice',
        contactInfo: '+1-555-0100',
        avatar: 'https://example.com/avatar.png',
        role: 'user',
        isSuspended: false,
        createdAt,
      },
    });
  });

  test('updateProfile uploads req.file avatar to Cloudinary and persists secure_url', async () => {
    const originalFindByIdAndUpdate = User.findByIdAndUpdate;
    const tmpFile = path.join(os.tmpdir(), `bidnow-avatar-${Date.now()}.png`);
    fs.writeFileSync(tmpFile, 'fake-avatar');

    setCloudinaryUploader({
      async upload(_filePath, opts) {
        assert.equal(opts.folder, 'bidnow/avatars');
        return { secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.png' };
      },
    });

    let capturedUpdates = null;
    try {
      User.findByIdAndUpdate = async (_id, update) => {
        capturedUpdates = update.$set;
        return {
          _id: 'user-123',
          email: 'bidder@example.com',
          displayName: 'Alice',
          contactInfo: '',
          avatar: update.$set.avatar,
          role: 'user',
          isSuspended: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      };

      const req = {
        user: { _id: 'user-123' },
        body: { displayName: 'Alice' },
        file: { filename: 'avatar.png', path: tmpFile },
      };
      let statusCode = null;
      let payload = null;
      const res = {
        status(code) {
          statusCode = code;
          return this;
        },
        json(body) {
          payload = body;
          return this;
        },
      };

      await updateProfile(req, res, (err) => { throw err; });

      assert.equal(statusCode, 200);
      assert.equal(capturedUpdates.avatar, 'https://res.cloudinary.com/demo/image/upload/v1/avatar.png');
      assert.equal(payload.user.avatar, 'https://res.cloudinary.com/demo/image/upload/v1/avatar.png');
      assert.equal(fs.existsSync(tmpFile), false);
    } finally {
      User.findByIdAndUpdate = originalFindByIdAndUpdate;
      setCloudinaryUploader(null);
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });
});
