import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import User from '../src/models/User.js';
import { Notification } from '../src/models/Notification.js';
import notificationService from '../src/services/notification.service.js';

describe('NotificationService', () => {
  test('broadcastSystemAnnouncement persists per-user notifications with valid _id and emits to user rooms', async () => {
    const origUserFind = User.find;
    const origInsertMany = Notification.insertMany;
    const origIo = notificationService.io;
    const emitted = [];

    notificationService.init({
      to(room) {
        return {
          emit(event, payload) {
            emitted.push({ room, event, payload });
          },
        };
      },
    });

    try {
      User.find = () => ({
        select() { return this; },
        async lean() { return [{ _id: 'u-1' }, { _id: 'u-2' }]; },
      });

      Notification.insertMany = async (docs) =>
        docs.map((d, idx) => ({
          ...d,
          _id: `notif-${idx + 1}`,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        }));

      const res = await notificationService.broadcastSystemAnnouncement({
        title: 'Maintenance',
        message: 'Window at midnight',
      });

      assert.equal(res.recipientCount, 2);
      const u1Notif = emitted.find((e) => e.room === 'user:u-1' && e.event === 'notification');
      assert.equal(u1Notif.payload._id, 'notif-1');
      assert.equal(u1Notif.payload.isRead, false);
    } finally {
      User.find = origUserFind;
      Notification.insertMany = origInsertMany;
      notificationService.init(origIo);
    }
  });

  test('sendNotification reuses the existing record when notificationKey already exists', async () => {
    const origCreate = Notification.create;
    const origFindOne = Notification.findOne;
    const origIo = notificationService.io;
    const emitted = [];
    let createAttempts = 0;

    notificationService.init({
      to(room) {
        return {
          emit(event, payload) {
            emitted.push({ room, event, payload });
          },
        };
      },
    });

    try {
      Notification.create = async () => {
        createAttempts += 1;
        const err = new Error('duplicate key');
        err.code = 11000;
        throw err;
      };
      Notification.findOne = () => ({
        async lean() {
          return {
            _id: 'notif-existing',
            title: 'Listing Removed by Moderator',
            message: 'Removed',
            data: {},
            createdAt: new Date('2026-01-02T00:00:00Z'),
          };
        },
      });

      const first = await notificationService.sendNotification({
        userId: 'u-9',
        type: 'system',
        message: 'Removed',
        notificationKey: 'auction-removed:507f1f77bcf86cd799439011',
      });
      const second = await notificationService.sendNotification({
        userId: 'u-9',
        type: 'system',
        message: 'Removed',
        notificationKey: 'auction-removed:507f1f77bcf86cd799439011',
      });

      assert.equal(createAttempts, 2);
      assert.equal(first._id, 'notif-existing');
      assert.equal(second._id, 'notif-existing');
      // Retries reuse the stored notification without emitting a duplicate push.
      assert.equal(emitted.length, 0);
    } finally {
      Notification.create = origCreate;
      Notification.findOne = origFindOne;
      notificationService.init(origIo);
    }
  });

  test('sendNotification still surfaces unrelated persistence failures', async () => {
    const origCreate = Notification.create;

    try {
      Notification.create = async () => {
        throw new Error('validation failed');
      };

      await assert.rejects(
        () =>
          notificationService.sendNotification({
            userId: 'u-10',
            type: 'system',
            message: 'Broken',
            notificationKey: 'auction-removed:broken',
          }),
        /validation failed/
      );
    } finally {
      Notification.create = origCreate;
    }
  });
});
