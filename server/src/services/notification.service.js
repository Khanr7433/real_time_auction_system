import { Notification } from '../models/Notification.js';
import User from '../models/User.js';

class NotificationService {
  constructor() {
    this.io = null;
  }

  init(io) {
    this.io = io;
  }

  /**
   * Persists a notification to MongoDB and delivers it via WebSocket if the user is connected.
   */
  async sendNotification({ userId, type, title, message, data = {}, notificationKey = null }) {
    if (!userId || !type || !message) {
      throw new Error('userId, type, and message are required for notifications');
    }

    const notification = await this.persistNotification({
      userId,
      type,
      title,
      message,
      data,
      notificationKey,
    });

    // A duplicate key means the retry reuses the existing record; do not re-emit.
    if (notification.duplicate) {
      return notification.record;
    }

    if (this.io) {
      const userRoom = `user:${userId.toString()}`;
      const payload = {
        _id: notification.record._id.toString(),
        userId: userId.toString(),
        type,
        title: notification.record.title,
        message: notification.record.message,
        data: notification.record.data,
        isRead: false,
        createdAt: notification.record.createdAt,
      };

      this.io.to(userRoom).emit(type, payload);
      this.io.to(userRoom).emit('notification', payload);
    }

    return notification.record;
  }

  /**
   * Inserts the notification, converting a duplicate notificationKey into the
   * existing record so retried operations never create a second notification.
   */
  async persistNotification({ userId, type, title, message, data, notificationKey }) {
    try {
      const record = await Notification.create({
        userId,
        type,
        title: title || '',
        message,
        data,
        isRead: false,
        notificationKey,
      });
      return { record, duplicate: false };
    } catch (err) {
      if (err?.code === 11000 && notificationKey) {
        const existing = await Notification.findOne({ notificationKey }).lean();
        if (existing) return { record: existing, duplicate: true };
      }
      throw err;
    }
  }

  /**
   * Persists per-user system announcements in MongoDB and delivers them via WebSocket.
   */
  async broadcastSystemAnnouncement({ title, message, data = {} }) {
    if (!message) {
      throw new Error('Message is required for system announcements');
    }

    const normalizedTitle = title || 'System Announcement';
    const activeUsers = await User.find({ isSuspended: false }).select('_id').lean();

    let insertedNotifications = [];
    if (Array.isArray(activeUsers) && activeUsers.length > 0) {
      const docs = activeUsers.map((u) => ({
        userId: u._id,
        type: 'system_announcement',
        title: normalizedTitle,
        message,
        data,
        isRead: false,
      }));
      insertedNotifications = await Notification.insertMany(docs);
    }

    if (this.io) {
      for (const notif of insertedNotifications) {
        const uid = notif.userId.toString();
        const payload = {
          _id: notif._id.toString(),
          userId: uid,
          type: 'system_announcement',
          title: notif.title,
          message: notif.message,
          data: notif.data,
          isRead: false,
          createdAt: notif.createdAt,
        };
        const userRoom = `user:${uid}`;
        this.io.to(userRoom).emit('system_announcement', payload);
        this.io.to(userRoom).emit('notification', payload);
      }
    }

    return {
      type: 'system_announcement',
      title: normalizedTitle,
      message,
      data,
      recipientCount: insertedNotifications.length,
      createdAt: new Date(),
    };
  }
}

export const notificationService = new NotificationService();
export default notificationService;
