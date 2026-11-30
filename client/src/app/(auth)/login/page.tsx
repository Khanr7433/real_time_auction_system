'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardBody } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

export default function LoginPage() {
  const router = useRouter();
  const { login, verifyLoginOtp, resendLoginOtp, verifyEmailOtp, resendVerificationOtp } = useAuth();

  const [step, setStep] = useState<'credentials' | 'otp' | 'verify'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [pendingEmail, setPendingEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!email.trim() || !/\S+@\S+\.\S+/.test(email)) {
      setError('Please provide a valid email address');
      return;
    }
    if (!password) {
      setError('Password is required');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await login(email, password);
      if (res.success && res.requiresOtp) {
        setPendingEmail(res.email || email.trim());
        setNotice(res.message || 'A 6-digit login code has been sent to your email.');
        setStep('otp');
      } else if (res.requiresVerification) {
        setPendingEmail(res.email || email.trim());
        setNotice(res.error || 'Please verify your email address first. A new code has been sent.');
        setStep('verify');
      } else if (res.success) {
        router.push('/');
      } else {
        setError(res.error || 'Invalid credentials');
      }
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!/^\d{6}$/.test(otp.trim())) {
      setError('Please enter the 6-digit code from your email');
      return;
    }

    setIsSubmitting(true);
    try {
      const targetEmail = pendingEmail || email;
      const res =
        step === 'verify'
          ? await verifyEmailOtp(targetEmail, otp.trim())
          : await verifyLoginOtp(targetEmail, otp.trim());
      if (res.success) {
        router.push('/');
      } else {
        setError(res.error || 'Invalid or expired code');
      }
    } catch {
      setError('An unexpected error occurred. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    setError(null);
    setNotice(null);
    setIsSubmitting(true);
    try {
      const targetEmail = pendingEmail || email;
      const res =
        step === 'verify'
          ? await resendVerificationOtp(targetEmail)
          : await resendLoginOtp(targetEmail);
      if (res.success) {
        setNotice(res.message || 'A new code has been sent to your email.');
      } else {
        setError(res.error || 'Unable to resend code');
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
                {step === 'credentials'
                  ? 'Welcome back'
                  : step === 'verify'
                    ? 'Verify your email'
                    : 'Enter login code'}
              </h1>
              <p className="text-sm text-muted-foreground">
                {step === 'credentials' ? (
                  <>
                    Sign in to manage your listings and place <span className="highlight">instant live bids</span> on auctions.
                  </>
                ) : (
                  <>
                    Enter the 6-digit code sent to <span className="highlight">{pendingEmail || email}</span>.
                  </>
                )}
              </p>
            </div>

            {step === 'credentials' ? (
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && <Alert tone="danger">{error}</Alert>}

                <div className="space-y-1.5">
                  <label htmlFor="login-email" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    Email address
                  </label>
                  <Input
                    id="login-email"
                    type="email"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                      Password
                    </label>
                    <Link
                      href="/forgot-password"
                      className="text-xs text-muted-foreground hover:text-brand"
                    >
                      Forgot password?
                    </Link>
                  </div>
                  <Input
                    id="login-password"
                    type="password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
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
                  {isSubmitting ? 'Sending code...' : 'Sign in'}
                </Button>

                <p className="text-center text-xs text-muted-foreground pt-2">
                  Don&apos;t have an account yet?{' '}
                  <Link
                    href="/register"
                    className="font-medium text-foreground hover:text-brand underline underline-offset-4"
                  >
                    Create one now
                  </Link>
                </p>
              </form>
            ) : (
              <form onSubmit={handleVerifyCode} className="space-y-4">
                {error && <Alert tone="danger">{error}</Alert>}
                {notice && <Alert tone="success">{notice}</Alert>}

                <div className="space-y-1.5">
                  <label htmlFor="login-otp" className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                    One-time code
                  </label>
                  <Input
                    id="login-otp"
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
                  {isSubmitting ? 'Verifying...' : 'Verify and sign in'}
                </Button>

                <div className="flex items-center justify-between pt-2 text-xs">
                  <button
                    type="button"
                    onClick={handleResendCode}
                    disabled={isSubmitting}
                    className="text-muted-foreground hover:text-foreground underline underline-offset-4 cursor-pointer disabled:opacity-50"
                  >
                    Resend code
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setStep('credentials');
                      setOtp('');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-muted-foreground hover:text-foreground underline underline-offset-4 cursor-pointer"
                  >
                    Back to sign in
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

