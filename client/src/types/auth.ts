export interface User {
  id: string;
  _id?: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  avatar?: string;
  contactInfo?: string;
  isSuspended?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthResponse {
  token: string;
  user: User;
  message?: string;
}

export interface AuthActionResult {
  success: boolean;
  requiresVerification?: boolean;
  requiresOtp?: boolean;
  email?: string;
  message?: string;
  error?: string;
}

export interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<AuthActionResult>;
  verifyLoginOtp: (email: string, otp: string) => Promise<AuthActionResult>;
  resendLoginOtp: (email: string) => Promise<AuthActionResult>;
  register: (email: string, password: string, displayName: string) => Promise<AuthActionResult>;
  verifyEmailOtp: (email: string, otp: string) => Promise<AuthActionResult>;
  resendVerificationOtp: (email: string) => Promise<AuthActionResult>;
  logout: () => Promise<AuthActionResult>;
  updateUser: (updatedData: Partial<User>) => void;
}

