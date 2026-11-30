'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardBody } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

export default function RegisterPage() {
  const router = useRouter();
  const { register, verifyEmailOtp, resendVerificationOtp } = useAuth();

  const [step, setStep] = useState<'details' | 'verify'>('details');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [pendingEmail, setPendingEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    // Validation
    if (!displayName.trim()) {
      setError('Display name is required');
      return;
    }
    if (!email.trim() || !/\S+@\S+\.\S+/.test(email)) {
      setError('Please provide a valid email address');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await register(email, password, displayName);
      if (res.success && res.requiresVerification) {
        setPendingEmail(res.email || email.trim());
        setNotice(res.message || 'Verification code sent to your email.');
        setStep('verify');
      } else if (res.success) {
        router.push('/');
      } else {
        setError(res.error || 'Registration failed');
      }
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Please enter the 6-digit verification code from your email');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await verifyEmailOtp(pendingEmail || email, otp.trim());
      if (res.success) {
        router.push('/');
      } else {
        setError(res.error || 'Invalid or expired verification code');
      }
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setNotice(null);
    setIsSubmitting(true);
    try {
      const res = await resendVerificationOtp(pendingEmail || email);
      if (res.success) {
        setNotice(res.message || 'A new verification code has been sent.');
      } else {
        setError(res.error || 'Unable to resend verification code');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 flex items-center justify-center p-6 sm:p-12 relative isolate overflow-x-clip">
      <div className="w-full max-w-md">
        <Card className="sm:opacity-100">
          <CardBody className="p-6 sm:p-8 gap-6">
            <div className="text-center space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {step === 'verify' ? 'Verify your email' : 'Create your account'}
              </h1>
              <p className="text-sm text-muted-foreground">
                {step === 'verify' ? (
                  <>
                    Enter the 6-digit code sent to <span className="highlight">{pendingEmail || email}</span>.
                  </>
                ) : (
                  <>
                    Join BidNow to participate in <span className="highlight">live real-time auctions</span> with zero latency.
                  </>
                )}
              </p>
            </div>

            {step === 'details' ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && <Alert tone="danger">{error}</Alert>}

                <div className="space-y-1.5">
                  <label htmlFor="register-display-name" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Display name
                  </label>
                  <Input
                    id="register-display-name"
                    type="text"
                    placeholder="e.g. Alex Morgan"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="register-email" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Email address
                  </label>
                  <Input
                    id="register-email"
                    type="email"
                    placeholder="alex@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="register-password" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Password
                  </label>
                  <Input
                    id="register-password"
                    type="password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="register-confirm-password" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Confirm password
                  </label>
                  <Input
                    id="register-confirm-password"
                    type="password"
                    placeholder="Repeat your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                  />
                </div>

                <Button
                  type="submit"
                  variant="solid"
                  size="lg"
                  className="w-full mt-2"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? 'Creating account...' : 'Create account'}
                </Button>

                <p className="text-center text-xs text-muted-foreground pt-2">
                  Already have an account?{' '}
                  <Link
                    href="/login"
                    className="font-medium text-foreground hover:text-brand underline underline-offset-4"
                  >
                    Sign in
                  </Link>
                </p>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                {error && <Alert tone="danger">{error}</Alert>}
                {notice && <Alert tone="success">{notice}</Alert>}

                <div className="space-y-1.5">
                  <label htmlFor="register-otp" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Verification code
                  </label>
                  <Input
                    id="register-otp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="6-digit code"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                  />
                </div>

                <Button
                  type="submit"
                  variant="solid"
                  size="lg"
                  className="w-full mt-2"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? 'Verifying...' : 'Verify email and continue'}
                </Button>

                <div className="flex items-center justify-between pt-2 text-xs">
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={isSubmitting}
                    className="text-muted-foreground hover:text-foreground underline underline-offset-4 cursor-pointer disabled:opacity-50"
                  >
                    Resend code
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStep('details');
                      setOtp('');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-muted-foreground hover:text-foreground underline underline-offset-4 cursor-pointer"
                  >
                    Change details
                  </button>
                </div>
              </form>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

