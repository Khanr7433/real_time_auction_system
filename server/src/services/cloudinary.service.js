import { v2 as cloudinary } from 'cloudinary';
import fs from 'node:fs';

let customUploader = null;

function safeUnlink(localFilePath) {
  if (!localFilePath) return;
  try {
    if (fs.existsSync(localFilePath)) {
      fs.unlinkSync(localFilePath);
    }
  } catch {
    // Best-effort temp file cleanup
  }
}

export function setCloudinaryUploader(uploader) {
  customUploader = uploader;
}

export function isCloudinaryConfigured() {
  return Boolean(
    customUploader ||
      (process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET)
  );
}

export async function uploadOnCloudinary(localFilePath, { folder = 'bidnow' } = {}) {
  if (!localFilePath) {
    const err = new Error('File path is required');
    err.status = 400;
    throw err;
  }

  try {
    let uploader = customUploader;
    if (!uploader) {
      cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
      });
      uploader = cloudinary.uploader;
    }

    const response = await uploader.upload(localFilePath, {
      resource_type: 'auto',
      folder,
    });

    safeUnlink(localFilePath);
    return response;
  } catch (error) {
    safeUnlink(localFilePath);
    const err = new Error(error?.message || 'Error while uploading file to Cloudinary');
    err.status = 500;
    throw err;
  }
}

/**
 * Uploads a Multer file to Cloudinary when configured, returning its HTTPS URL,
 * or falls back to the local `/uploads/<filename>` path when unconfigured.
 */
export async function resolveUploadedMediaUrl(file, { folder = 'bidnow' } = {}) {
  if (!file) return '';
  if (!isCloudinaryConfigured()) {
    return `/uploads/${file.filename}`;
  }
  const uploaded = await uploadOnCloudinary(file.path, { folder });
  return uploaded?.secure_url || uploaded?.url || `/uploads/${file.filename}`;
}
