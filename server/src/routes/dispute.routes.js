import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createDispute } from '../controllers/dispute.controller.js';
import authenticate from '../middleware/auth.middleware.js';

const router = Router();

const disputeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many dispute submissions from this IP. Please try again later.' },
});

// Protected route: file a new dispute
router.post('/', authenticate, disputeLimiter, createDispute);

export default router;
