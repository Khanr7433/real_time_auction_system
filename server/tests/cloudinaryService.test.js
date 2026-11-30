import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  uploadOnCloudinary,
  resolveUploadedMediaUrl,
  setCloudinaryUploader,
} from '../src/services/cloudinary.service.js';

describe('CloudinaryService', () => {
  test('uploadOnCloudinary uploads file, returns response, and removes temp file', async () => {
    const tmpFile = path.join(os.tmpdir(), `bidnow-cld-ok-${Date.now()}.png`);
    fs.writeFileSync(tmpFile, 'fake-image');

    setCloudinaryUploader({
      async upload(filePath, opts) {
        assert.equal(filePath, tmpFile);
        assert.equal(opts.resource_type, 'auto');
        assert.equal(opts.folder, 'bidnow/auctions');
        return { secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/sample.png' };
      },
    });

    try {
      const res = await uploadOnCloudinary(tmpFile, { folder: 'bidnow/auctions' });
      assert.equal(res.secure_url, 'https://res.cloudinary.com/demo/image/upload/v1/sample.png');
      assert.equal(fs.existsSync(tmpFile), false);
    } finally {
      setCloudinaryUploader(null);
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  test('uploadOnCloudinary safely removes temp file and throws 500 when upload fails', async () => {
    const tmpFile = path.join(os.tmpdir(), `bidnow-cld-fail-${Date.now()}.png`);
    fs.writeFileSync(tmpFile, 'fake-image');

    setCloudinaryUploader({
      async upload() {
        throw new Error('Cloudinary network error');
      },
    });

    try {
      await assert.rejects(
        () => uploadOnCloudinary(tmpFile),
        (err) => err.status === 500 && /Cloudinary network error/.test(err.message)
      );
      assert.equal(fs.existsSync(tmpFile), false);
    } finally {
      setCloudinaryUploader(null);
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  test('resolveUploadedMediaUrl falls back to local /uploads path when unconfigured', async () => {
    const origName = process.env.CLOUDINARY_CLOUD_NAME;
    const origKey = process.env.CLOUDINARY_API_KEY;
    const origSecret = process.env.CLOUDINARY_API_SECRET;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    setCloudinaryUploader(null);

    try {
      const url = await resolveUploadedMediaUrl({ filename: 'auction-123.webp', path: '/tmp/auction-123.webp' });
      assert.equal(url, '/uploads/auction-123.webp');
    } finally {
      if (origName !== undefined) process.env.CLOUDINARY_CLOUD_NAME = origName;
      if (origKey !== undefined) process.env.CLOUDINARY_API_KEY = origKey;
      if (origSecret !== undefined) process.env.CLOUDINARY_API_SECRET = origSecret;
    }
  });
});
