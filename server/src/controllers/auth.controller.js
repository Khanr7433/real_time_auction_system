import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { generateToken, revokeToken } from '../utils/token.js';
import emailService from '../services/email.service.js';

const GENERIC_FORGOT_PASSWORD_MESSAGE =
  'If this email is registered, a password reset link has been sent.';
const GENERIC_RESEND_VERIFICATION_MESSAGE =
  'If this email is pending verification, a new code has been sent.';
const GENERIC_RESEND_LOGIN_OTP_MESSAGE =
  'If an active sign-in is pending, a new code has been sent.';
const OTP_EXPIRY_MS = 10 * 60 * 1000; // 10 minutes
const MAX_OTP_ATTEMPTS = 5;

function generateOtpCode() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashSecret(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function incrementOtpAttempts(user) {
  if (mongoose.connection?.readyState === 1 && user?._id) {
    const updated = await User.findOneAndUpdate(
      { _id: user._id, otpAttempts: { $lt: MAX_OTP_ATTEMPTS } },
      { $inc: { otpAttempts: 1 } },
      { new: true }
    );
    if (updated) {
      user.otpAttempts = updated.otpAttempts;
      return updated.otpAttempts;
    }
    return MAX_OTP_ATTEMPTS;
  }
  user.otpAttempts = (user.otpAttempts || 0) + 1;
  await user.save();
  return user.otpAttempts;
}

// POST /api/auth/register
const register = async (req, res, next) => {
  try {
    const { email, password, displayName, contactInfo } = req.body || {};

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }

    if (displayName !== undefined && typeof displayName !== 'string') {
      return res.status(400).json({ error: 'Display name must be a string' });
    }
    if (contactInfo !== undefined && typeof contactInfo !== 'string') {
      return res.status(400).json({ error: 'Contact info must be a string' });
    }

    // Check duplicate email
    const normalizedEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser && existingUser.isEmailVerified !== false) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await User.hashPassword(password);
    const otp = generateOtpCode();
    const otpHash = hashSecret(otp);
    const otpExpires = new Date(Date.now() + OTP_EXPIRY_MS);

    let user;
    if (existingUser && existingUser.isEmailVerified === false) {
      existingUser.passwordHash = passwordHash;
      existingUser.displayName = displayName?.trim() || existingUser.displayName || normalizedEmail.split('@')[0];
      existingUser.contactInfo = contactInfo?.trim() || existingUser.contactInfo || '';
      existingUser.emailVerificationOtpHash = otpHash;
      existingUser.emailVerificationOtpExpires = otpExpires;
      existingUser.otpAttempts = 0;
      await existingUser.save();
      user = existingUser;
    } else {
      user = await User.create({
        email: normalizedEmail,
        passwordHash,
        displayName: displayName?.trim() || normalizedEmail.split('@')[0],
        contactInfo: contactInfo?.trim() || '',
        role: 'user',
        isEmailVerified: false,
        emailVerificationOtpHash: otpHash,
        emailVerificationOtpExpires: otpExpires,
        otpAttempts: 0,
      });
    }

    await emailService.sendVerificationOtpEmail({
      to: user.email,
      otp,
    });

    return res.status(201).json({
      message: 'Verification code sent to your email. Please verify to activate your account.',
      requiresVerification: true,
      email: user.email,
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/verify-email
const verifyEmail = async (req, res, next) => {
  try {
    const { email, otp } = req.body || {};

    if (typeof email !== 'string' || typeof otp !== 'string' || !email.trim() || !otp.trim()) {
      return res.status(400).json({ error: 'Email and verification code are required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || user.isEmailVerified !== false) {
      return res.status(400).json({ error: 'Verification code is invalid or has expired' });
    }

    if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      user.emailVerificationOtpHash = null;
      user.emailVerificationOtpExpires = null;
      await user.save();
      return res.status(429).json({ error: 'Too many invalid attempts. Please request a new verification code.' });
    }

    if (
      !user.emailVerificationOtpHash ||
      !user.emailVerificationOtpExpires ||
      user.emailVerificationOtpExpires <= new Date()
    ) {
      return res.status(400).json({ error: 'Verification code is invalid or has expired' });
    }

    if (hashSecret(otp.trim()) !== user.emailVerificationOtpHash) {
      await incrementOtpAttempts(user);
      return res.status(400).json({ error: 'Verification code is invalid or has expired' });
    }

    user.isEmailVerified = true;
    user.emailVerificationOtpHash = null;
    user.emailVerificationOtpExpires = null;
    user.otpAttempts = 0;
    await user.save();

    const token = generateToken(user);

    return res.status(200).json({
      message: 'Email verified successfully',
      token,
      user: user.toJSON(),
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/resend-verification
const resendVerification = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || user.isEmailVerified !== false) {
      return res.status(200).json({ message: GENERIC_RESEND_VERIFICATION_MESSAGE });
    }

    const otp = generateOtpCode();
    user.emailVerificationOtpHash = hashSecret(otp);
    user.emailVerificationOtpExpires = new Date(Date.now() + OTP_EXPIRY_MS);
    user.otpAttempts = 0;
    await user.save();

    await emailService.sendVerificationOtpEmail({
      to: user.email,
      otp,
    });

    return res.status(200).json({ message: GENERIC_RESEND_VERIFICATION_MESSAGE });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/login
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    // Reject without revealing whether email, password, or suspension status matched
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user.isSuspended) {
      return res.status(403).json({ error: 'Your account has been suspended. Please contact support.' });
    }

    if (user.isEmailVerified === false) {
      const verificationOtp = generateOtpCode();
      user.emailVerificationOtpHash = hashSecret(verificationOtp);
      user.emailVerificationOtpExpires = new Date(Date.now() + OTP_EXPIRY_MS);
      user.otpAttempts = 0;
      await user.save();

      await emailService.sendVerificationOtpEmail({
        to: user.email,
        otp: verificationOtp,
      });

      return res.status(403).json({
        error: 'Please verify your email address before signing in. A new code has been sent.',
        requiresVerification: true,
        email: user.email,
      });
    }

    const otp = generateOtpCode();
    user.loginOtpHash = hashSecret(otp);
    user.loginOtpExpires = new Date(Date.now() + OTP_EXPIRY_MS);
    user.otpAttempts = 0;
    await user.save();

    await emailService.sendLoginOtpEmail({
      to: user.email,
      otp,
    });

    return res.status(200).json({
      message: 'A 6-digit login code has been sent to your email.',
      requiresOtp: true,
      email: user.email,
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/verify-login-otp
const verifyLoginOtp = async (req, res, next) => {
  try {
    const { email, otp } = req.body || {};

    if (typeof email !== 'string' || typeof otp !== 'string' || !email.trim() || !otp.trim()) {
      return res.status(400).json({ error: 'Email and login code are required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(401).json({ error: 'Login code is invalid or has expired' });
    }

    if (user.isSuspended) {
      return res.status(403).json({ error: 'Your account has been suspended. Please contact support.' });
    }

    if ((user.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      user.loginOtpHash = null;
      user.loginOtpExpires = null;
      await user.save();
      return res.status(429).json({ error: 'Too many invalid attempts. Please sign in again to request a new code.' });
    }

    if (!user.loginOtpHash || !user.loginOtpExpires || user.loginOtpExpires <= new Date()) {
      return res.status(401).json({ error: 'Login code is invalid or has expired' });
    }

    if (hashSecret(otp.trim()) !== user.loginOtpHash) {
      await incrementOtpAttempts(user);
      return res.status(401).json({ error: 'Login code is invalid or has expired' });
    }

    user.loginOtpHash = null;
    user.loginOtpExpires = null;
    user.otpAttempts = 0;
    await user.save();

    const token = generateToken(user);

    return res.status(200).json({
      message: 'Login successful',
      token,
      user: user.toJSON(),
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/resend-login-otp
const resendLoginOtp = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || user.isSuspended || user.isEmailVerified === false || !user.loginOtpHash) {
      return res.status(200).json({ message: GENERIC_RESEND_LOGIN_OTP_MESSAGE });
    }

    const otp = generateOtpCode();
    user.loginOtpHash = hashSecret(otp);
    user.loginOtpExpires = new Date(Date.now() + OTP_EXPIRY_MS);
    user.otpAttempts = 0;
    await user.save();

    await emailService.sendLoginOtpEmail({
      to: user.email,
      otp,
    });

    return res.status(200).json({ message: GENERIC_RESEND_LOGIN_OTP_MESSAGE });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/logout
const logout = async (req, res, next) => {
  try {
    const token = req.token || (req.headers.authorization && req.headers.authorization.split(' ')[1]);
    if (token) {
      try {
        await revokeToken(token);
      } catch (err) {
        // If revocation persistence fails, clear local credentials but warn user
        return res.status(500).json({
          message: 'Local session cleared, but server-side revocation could not be confirmed. Please try again.',
          warning: 'server_revocation_failed',
        });
      }
    }

    return res.status(200).json({ message: 'Logout successful. Session invalidated.' });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/forgot-password
const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(200).json({ message: GENERIC_FORGOT_PASSWORD_MESSAGE });
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    user.resetPasswordToken = tokenHash;
    user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);
    await user.save();

    await emailService.sendPasswordResetEmail({
      to: user.email,
      resetToken,
    });

    return res.status(200).json({ message: GENERIC_FORGOT_PASSWORD_MESSAGE });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/reset-password
const resetPassword = async (req, res, next) => {
  try {
    const { token, newPassword } = req.body || {};

    if (typeof token !== 'string' || typeof newPassword !== 'string' || !token.trim() || !newPassword) {
      return res.status(400).json({ error: 'Token and newPassword are required' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }

    const tokenHash = crypto.createHash('sha256').update(token.trim()).digest('hex');

    const user = await User.findOne({
      resetPasswordToken: tokenHash,
      resetPasswordExpires: { $gt: new Date() },
    });

    if (!user) {
      return res.status(400).json({ error: 'Password reset token is invalid or has expired' });
    }

    // Hash new password, clear reset & OTP fields, and revoke existing sessions
    user.passwordHash = await User.hashPassword(newPassword);
    user.resetPasswordToken = null;
    user.resetPasswordExpires = null;
    user.loginOtpHash = null;
    user.loginOtpExpires = null;
    user.emailVerificationOtpHash = null;
    user.emailVerificationOtpExpires = null;
    user.otpAttempts = 0;
    user.tokenVersion = (typeof user.tokenVersion === 'number' ? user.tokenVersion : 0) + 1;
    await user.save();

    const io = req.app?.get?.('io');
    if (io) {
      io.in(`user:${user._id.toString()}`).disconnectSockets(true);
    }

    return res.status(200).json({ message: 'Password has been reset successfully. You can now log in.' });
  } catch (err) {
    next(err);
  }
};

export {
  register,
  verifyEmail,
  resendVerification,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  logout,
  forgotPassword,
  resetPassword,
};
