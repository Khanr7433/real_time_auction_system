import nodemailer from 'nodemailer';
import config from '../config/index.js';

class EmailService {
  constructor() {
    this.customTransport = null;
    this.cachedTransport = null;
    this.cachedConfigKey = null;
  }

  /**
   * Override transport (primarily for unit/integration testing).
   */
  setTransport(transport) {
    this.customTransport = transport;
    this.cachedTransport = null;
    this.cachedConfigKey = null;
  }

  createTransport() {
    if (this.customTransport) {
      return this.customTransport;
    }

    const smtpHost = process.env.SMTP_HOST || (process.env.SMTP_EMAIL ? 'smtp.gmail.com' : '');
    if (smtpHost) {
      const port = Number(process.env.SMTP_PORT) || 587;
      const secure = process.env.SMTP_SECURE === 'true' || port === 465;
      const smtpUser = process.env.SMTP_EMAIL || process.env.SMTP_USER;
      const smtpPass = process.env.SMTP_EMAIL_PASSWORD || process.env.SMTP_PASS || '';
      const configKey = `${smtpHost}:${port}:${secure}:${smtpUser || ''}:${smtpPass}`;

      if (!this.cachedTransport || this.cachedConfigKey !== configKey) {
        this.cachedTransport = nodemailer.createTransport({
          host: smtpHost,
          port,
          secure,
          auth: smtpUser ? { user: smtpUser, pass: smtpPass } : undefined,
        });
        this.cachedConfigKey = configKey;
      }
      return this.cachedTransport;
    }

    if (process.env.NODE_ENV === 'test') {
      return nodemailer.createTransport({ jsonTransport: true });
    }

    return null;
  }

  async _sendMail({ to, subject, text, html }) {
    const fallbackUser = process.env.SMTP_EMAIL || process.env.SMTP_USER;
    const from = process.env.EMAIL_FROM || (fallbackUser ? `BidNow <${fallbackUser}>` : 'BidNow <no-reply@bidnow.local>');

    const transport = this.createTransport();
    if (!transport) {
      console.warn('[EmailService] SMTP is not configured; email was not dispatched.');
      return { delivered: false, reason: 'smtp_not_configured' };
    }

    const info = await transport.sendMail({
      from,
      to,
      subject,
      text,
      html,
    });

    return { delivered: true, messageId: info?.messageId || null };
  }

  /**
   * Sends a password reset email containing a 1-hour reset link.
   */
  async sendPasswordResetEmail({ to, resetToken }) {
    if (!to || !resetToken) {
      throw new Error('Recipient email and resetToken are required');
    }

    const baseUrl = (config.clientUrl || 'http://localhost:3000').replace(/\/+$/, '');
    const resetUrl = `${baseUrl}/forgot-password?token=${encodeURIComponent(resetToken)}`;

    return this._sendMail({
      to,
      subject: 'Reset your BidNow password',
      text: [
        'We received a request to reset your BidNow password.',
        `Reset your password using this link (valid for 1 hour): ${resetUrl}`,
        `Or paste this reset token in the app: ${resetToken}`,
        'If you did not request a password reset, you can safely ignore this email.',
      ].join('\n\n'),
      html: `
        <p>We received a request to reset your BidNow password.</p>
        <p><a href="${resetUrl}">Reset your password</a> (valid for 1 hour).</p>
        <p>If the link does not open, paste this token in the password reset form:</p>
        <pre>${resetToken}</pre>
        <p>If you did not request a password reset, you can safely ignore this email.</p>
      `,
    });
  }

  /**
   * Sends a 6-digit email verification OTP for newly registered accounts.
   */
  async sendVerificationOtpEmail({ to, otp }) {
    if (!to || !otp) {
      throw new Error('Recipient email and otp are required');
    }

    return this._sendMail({
      to,
      subject: 'Verify your BidNow email address',
      text: [
        'Welcome to BidNow!',
        `Your email verification code is: ${otp}`,
        'This code expires in 10 minutes. If you did not create an account, you can ignore this email.',
      ].join('\n\n'),
      html: `
        <p>Welcome to BidNow!</p>
        <p>Your email verification code is:</p>
        <p style="font-size:24px;font-weight:bold;letter-spacing:4px;">${otp}</p>
        <p>This code expires in 10 minutes. If you did not create an account, you can safely ignore this email.</p>
      `,
    });
  }

  /**
   * Sends a 6-digit login OTP for two-step sign in.
   */
  async sendLoginOtpEmail({ to, otp }) {
    if (!to || !otp) {
      throw new Error('Recipient email and otp are required');
    }

    return this._sendMail({
      to,
      subject: 'Your BidNow sign-in code',
      text: [
        'We received a sign-in request for your BidNow account.',
        `Your one-time login code is: ${otp}`,
        'This code expires in 10 minutes. If you did not try to sign in, please reset your password.',
      ].join('\n\n'),
      html: `
        <p>We received a sign-in request for your BidNow account.</p>
        <p>Your one-time login code is:</p>
        <p style="font-size:24px;font-weight:bold;letter-spacing:4px;">${otp}</p>
        <p>This code expires in 10 minutes. If you did not try to sign in, please reset your password.</p>
      `,
    });
  }
}

export const emailService = new EmailService();
export default emailService;
