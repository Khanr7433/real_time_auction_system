import { verifyToken, isTokenRevoked } from '../utils/token.js';
import User from '../models/User.js';
import registerBiddingHandlers from './bidding.handler.js';

export function setupSocketAuth(io) {
  // Middleware to authenticate socket connections with JWT
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (socket.handshake.headers?.authorization &&
          socket.handshake.headers.authorization.split(' ')[1]);

      if (!token) {
        // Allow unauthenticated guest connection as a spectator
        socket.user = null;
        socket.userId = null;
        socket.isGuest = true;
        return next();
      }

      let decoded;
      try {
        decoded = verifyToken(token);
      } catch {
        return next(new Error('Authentication error: Invalid or expired token'));
      }

      try {
        if (await isTokenRevoked(token)) {
          return next(new Error('Authentication error: Token has been invalidated'));
        }
      } catch {
        // Fail closed: accept the connection only when revocation can be verified.
        return next(new Error('Authentication error: Session validation unavailable'));
      }

      const user = await User.findById(decoded.id);
      if (!user) {
        return next(new Error('Authentication error: User not found'));
      }

      const currentVersion = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
      const tokenVersion = typeof decoded.tokenVersion === 'number' ? decoded.tokenVersion : 0;
      if (tokenVersion !== currentVersion) {
        return next(new Error('Authentication error: Session invalidated'));
      }

      if (user.isSuspended) {
        return next(new Error('Authentication error: User account is suspended'));
      }

      // Attach authenticated user and handshake token to socket instance
      socket.user = user;
      socket.userId = user._id.toString();
      socket.handshakeToken = token;

      next();
    } catch (err) {
      next(new Error('Authentication error: ' + (err.message || 'Internal error')));
    }
  });
}

export function initSocket(io) {
  setupSocketAuth(io);

  io.on('connection', (socket) => {
    console.log(
      `Socket connected: ${socket.id} (${socket.user?.displayName || (socket.userId ? `User: ${socket.userId}` : 'Guest Spectator')})`
    );

    // Join user's personal room for direct notification delivery
    if (socket.userId) {
      socket.join(`user:${socket.userId}`);
    }

    // Register bidding event listeners
    registerBiddingHandlers(io, socket);

    socket.on('disconnect', (reason) => {
      console.log(`Socket disconnected: ${socket.id} (${reason})`);
    });
  });

  return io;
}

export default initSocket;
