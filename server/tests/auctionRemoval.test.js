import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Auction } from '../src/models/Auction.js';
import { Bid } from '../src/models/Bid.js';
import { AuctionRemovalJob } from '../src/models/AuctionRemovalJob.js';
import notificationService from '../src/services/notification.service.js';
import { setCloudinaryUploader } from '../src/services/cloudinary.service.js';
import {
  beginAuctionRemoval,
  runAuctionRemoval,
  removalNotificationKey,
} from '../src/services/auctionRemoval.service.js';

const AUCTION_ID = '507f1f77bcf86cd799439011';

function makeJob(overrides = {}) {
  return {
    auctionId: AUCTION_ID,
    reason: 'Counterfeit item',
    auctionTitle: 'Vintage watch',
    sellerId: '507f1f77bcf86cd799439022',
    finalBid: 250,
    images: [],
    pendingImages: [],
    stage: 'started',
    notificationKey: removalNotificationKey(AUCTION_ID),
    notificationSent: false,
    lastError: '',
    ...overrides,
  };
}

// Stubs the journal so stage transitions are observable without a database.
function stubJournal(initial) {
  let job = { ...initial };
  const original = AuctionRemovalJob.findOneAndUpdate;
  const stages = [];

  AuctionRemovalJob.findOneAndUpdate = async (_filter, update) => {
    job = { ...job, ...(update.$set || update.$setOnInsert || {}) };
    stages.push(job.stage);
    return job;
  };

  return {
    stages,
    get job() { return job; },
    restore() { AuctionRemovalJob.findOneAndUpdate = original; },
  };
}

describe('Auction removal journal', () => {
  test('stages run in order and complete with a single seller notification', async () => {
    const journal = stubJournal(makeJob());
    const originals = {
      updateOne: Auction.updateOne,
      findByIdAndDelete: Auction.findByIdAndDelete,
      deleteMany: Bid.deleteMany,
      sendNotification: notificationService.sendNotification,
    };
    const closedStatuses = [];
    const notifications = [];

    try {
      Auction.updateOne = async (_filter, update) => {
        closedStatuses.push(update.$set.status);
        return {};
      };
      Auction.findByIdAndDelete = async () => ({});
      Bid.deleteMany = async () => ({});
      notificationService.sendNotification = async (payload) => {
        notifications.push(payload);
      };

      const result = await runAuctionRemoval(journal.job);

      assert.equal(result.complete, true);
      assert.deepEqual(closedStatuses, ['admin-terminated']);
      assert.deepEqual(journal.stages, [
        'auction-closed',
        'bids-removed',
        'auction-removed',
        'completed',
        'completed',
      ]);
      assert.equal(notifications.length, 1);
      assert.equal(
        notifications[0].notificationKey,
        removalNotificationKey(AUCTION_ID)
      );
      assert.equal(journal.job.notificationSent, true);
      assert.ok(journal.job.purgeAt instanceof Date);
    } finally {
      Auction.updateOne = originals.updateOne;
      Auction.findByIdAndDelete = originals.findByIdAndDelete;
      Bid.deleteMany = originals.deleteMany;
      notificationService.sendNotification = originals.sendNotification;
      journal.restore();
    }
  });

  test('a failed bid deletion keeps the listing closed and resumes without orphaning bids', async () => {
    const journal = stubJournal(makeJob());
    const originals = {
      updateOne: Auction.updateOne,
      findByIdAndDelete: Auction.findByIdAndDelete,
      deleteMany: Bid.deleteMany,
      sendNotification: notificationService.sendNotification,
    };
    let deleteAttempts = 0;
    let auctionDeleted = false;

    try {
      Auction.updateOne = async () => ({});
      Auction.findByIdAndDelete = async () => { auctionDeleted = true; return {}; };
      notificationService.sendNotification = async () => {};
      Bid.deleteMany = async () => {
        deleteAttempts += 1;
        if (deleteAttempts === 1) throw new Error('write conflict');
        return {};
      };

      const failed = await runAuctionRemoval(journal.job);

      assert.equal(failed.complete, false);
      assert.equal(failed.stage, 'auction-closed');
      assert.equal(auctionDeleted, false);
      assert.match(journal.job.lastError, /Bid removal failed/);

      // The retry resumes from the persisted stage and finishes removal.
      const retried = await runAuctionRemoval(journal.job);
      assert.equal(retried.complete, true);
      assert.equal(auctionDeleted, true);
      assert.equal(deleteAttempts, 2);
    } finally {
      Auction.updateOne = originals.updateOne;
      Auction.findByIdAndDelete = originals.findByIdAndDelete;
      Bid.deleteMany = originals.deleteMany;
      notificationService.sendNotification = originals.sendNotification;
      journal.restore();
    }
  });

  test('pending media keeps the job retryable until deletion succeeds', async () => {
    const cloudinaryUrl = 'https://res.cloudinary.com/demo/image/upload/v1/bidnow/a.jpg';
    const journal = stubJournal(
      makeJob({ stage: 'auction-removed', images: [cloudinaryUrl], pendingImages: [cloudinaryUrl] })
    );
    const original = notificationService.sendNotification;
    let destroyAttempts = 0;

    setCloudinaryUploader({
      async upload() { throw new Error('unused'); },
      async destroy() {
        destroyAttempts += 1;
        if (destroyAttempts === 1) throw new Error('cloudinary unavailable');
        return { result: 'ok' };
      },
    });

    try {
      notificationService.sendNotification = async () => {};

      const failed = await runAuctionRemoval(journal.job);
      assert.equal(failed.complete, false);
      assert.equal(failed.stage, 'media-pending');
      assert.deepEqual(journal.job.pendingImages, [cloudinaryUrl]);
      assert.match(journal.job.lastError, /could not be deleted/);

      const retried = await runAuctionRemoval(journal.job);
      assert.equal(retried.complete, true);
      assert.equal(journal.job.stage, 'completed');
      assert.deepEqual(journal.job.pendingImages, []);
      assert.equal(destroyAttempts, 2);
    } finally {
      setCloudinaryUploader(null);
      notificationService.sendNotification = original;
      journal.restore();
    }
  });

  test('a failed seller notification leaves the job incomplete so it can be retried', async () => {
    const journal = stubJournal(
      makeJob({
        stage: 'auction-removed',
        notificationSent: false,
      })
    );
    const original = notificationService.sendNotification;
    let attempts = 0;

    try {
      notificationService.sendNotification = async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('notification store unavailable');
      };

      const failed = await runAuctionRemoval(journal.job);
      assert.equal(failed.complete, false);
      assert.equal(journal.job.notificationSent, false);
      assert.match(journal.job.lastError, /Notification failed/);

      const retried = await runAuctionRemoval(journal.job);
      assert.equal(retried.complete, true);
      assert.equal(journal.job.notificationSent, true);
      assert.equal(attempts, 2);
    } finally {
      notificationService.sendNotification = original;
      journal.restore();
    }
  });

  test('beginAuctionRemoval returns no job when the auction never existed', async () => {
    const originalFindById = Auction.findById;
    const originalFindOne = AuctionRemovalJob.findOne;

    try {
      Auction.findById = () => ({ async lean() { return null; } });
      AuctionRemovalJob.findOne = () => ({ async lean() { return null; } });

      const result = await beginAuctionRemoval({
        auctionId: '507f1f77bcf86cd799439099',
        reason: 'Test',
      });

      assert.equal(result.auction, null);
      assert.equal(result.job, null);
    } finally {
      Auction.findById = originalFindById;
      AuctionRemovalJob.findOne = originalFindOne;
    }
  });

  test('beginAuctionRemoval reuses an existing job for a repeated request', async () => {
    const originalFindById = Auction.findById;
    const originalFindOne = AuctionRemovalJob.findOne;
    const originalFindOneAndUpdate = AuctionRemovalJob.findOneAndUpdate;
    const existing = makeJob({ stage: 'media-pending' });
    let createdNew = false;

    try {
      Auction.findById = () => ({ async lean() { return null; } });
      AuctionRemovalJob.findOne = () => ({ async lean() { return existing; } });
      AuctionRemovalJob.findOneAndUpdate = async () => { createdNew = true; return existing; };

      const result = await beginAuctionRemoval({
        auctionId: AUCTION_ID,
        reason: 'Different reason',
      });

      assert.equal(createdNew, false);
      assert.equal(result.job.stage, 'media-pending');
      assert.equal(result.job.reason, 'Counterfeit item');
    } finally {
      Auction.findById = originalFindById;
      AuctionRemovalJob.findOne = originalFindOne;
      AuctionRemovalJob.findOneAndUpdate = originalFindOneAndUpdate;
    }
  });
});
