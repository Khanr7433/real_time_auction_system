import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import User from '../src/models/User.js';
import { Auction } from '../src/models/Auction.js';
import { Bid } from '../src/models/Bid.js';
import { Dispute } from '../src/models/Dispute.js';
import { AuctionRemovalJob } from '../src/models/AuctionRemovalJob.js';
import notificationService from '../src/services/notification.service.js';
import { updateProfile } from '../src/controllers/user.controller.js';
import { createDispute } from '../src/controllers/dispute.controller.js';
import {
  getAnalytics,
  getUsers,
  suspendUser,
  reactivateUser,
  getAdminAuctions,
  deleteAdminAuction,
  terminateAuction,
  resolveDispute,
} from '../src/controllers/admin.controller.js';

function createMockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('User, Dispute & Admin Controller Hardening', () => {
  test('updateProfile rejects invalid avatar schemes', async () => {
    const res = createMockRes();
    await updateProfile(
      {
        user: { _id: '507f1f77bcf86cd799439011' },
        body: { avatar: 'javascript:alert(1)' },
      },
      res,
      (e) => { throw e; }
    );
    assert.equal(res.statusCode, 400);
  });

  test('createDispute returns 404 when referenced auction does not exist', async () => {
    const originalFindById = Auction.findById;
    try {
      Auction.findById = async () => null;
      const res = createMockRes();
      await createDispute(
        {
          user: { _id: '507f1f77bcf86cd799439011' },
          body: {
            auctionId: '507f1f77bcf86cd799439099',
            description: 'Seller never shipped item',
          },
        },
        res,
        (e) => { throw e; }
      );
      assert.equal(res.statusCode, 404);
    } finally {
      Auction.findById = originalFindById;
    }
  });

  test('getAnalytics includes pending auctions count', async () => {
    const origUserCount = User.countDocuments;
    const origAuctionAgg = Auction.aggregate;
    const origBidAgg = Bid.aggregate;
    const origDisputeCount = Dispute.countDocuments;

    try {
      User.countDocuments = async () => 5;
      Auction.aggregate = async () => [
        { _id: 'live', count: 2 },
        { _id: 'pending', count: 3 },
      ];
      Bid.aggregate = async () => [{ totalVolume: 500, totalBids: 4 }];
      Dispute.countDocuments = async () => 1;

      const res = createMockRes();
      await getAnalytics({}, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.auctions.pending, 3);
      assert.equal(res.body.auctions.total, 5);
    } finally {
      User.countDocuments = origUserCount;
      Auction.aggregate = origAuctionAgg;
      Bid.aggregate = origBidAgg;
      Dispute.countDocuments = origDisputeCount;
    }
  });

  test('getAdminAuctions matches seller displayName/email with escaped regex', async () => {
    const origUserFind = User.find;
    const origAuctionFind = Auction.find;
    const origAuctionCount = Auction.countDocuments;
    let capturedFilter = null;

    try {
      User.find = () => ({
        select() { return this; },
        async lean() { return [{ _id: 'seller-1' }]; },
      });
      Auction.find = (filter) => {
        capturedFilter = filter;
        return {
          populate() { return this; },
          sort() { return this; },
          skip() { return this; },
          limit() { return this; },
          async lean() { return []; },
        };
      };
      Auction.countDocuments = async () => 0;

      const res = createMockRes();
      await getAdminAuctions({ query: { search: 'alice+test' } }, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(capturedFilter.$or[2], { sellerId: { $in: ['seller-1'] } });
    } finally {
      User.find = origUserFind;
      Auction.find = origAuctionFind;
      Auction.countDocuments = origAuctionCount;
    }
  });

  test('deleteAdminAuction resumes removal through the durable journal', async () => {
    const origAuctionFind = Auction.findById;
    const origAuctionUpdate = Auction.updateOne;
    const origAuctionDelete = Auction.findByIdAndDelete;
    const origBidDel = Bid.deleteMany;
    const origAdvance = AuctionRemovalJob.findOneAndUpdate;
    const originalNotification = notificationService.sendNotification;
    let deletedBidFilter = null;
    let closedStatus = null;
    let emitted = null;
    let notified = 0;
    let job = {
      auctionId: '507f1f77bcf86cd799439011',
      reason: 'Counterfeit item',
      auctionTitle: 'Watch',
      sellerId: '507f1f77bcf86cd799439022',
      finalBid: 250,
      images: [],
      pendingImages: [],
      stage: 'started',
      notificationKey: 'auction-removed:507f1f77bcf86cd799439011',
      notificationSent: false,
    };

    try {
      Auction.findById = () => ({ async lean() { return {
        _id: '507f1f77bcf86cd799439011',
        title: 'Watch',
        currentBid: 250,
        images: [],
        sellerId: '507f1f77bcf86cd799439022',
      }; } });
      Auction.updateOne = async (_filter, update) => { closedStatus = update.$set.status; return {}; };
      Auction.findByIdAndDelete = async () => ({});
      AuctionRemovalJob.findOneAndUpdate = async (_filter, update) => {
        job = { ...job, ...(update.$set || update.$setOnInsert || {}) };
        return job;
      };
      Bid.deleteMany = async (f) => { deletedBidFilter = f; };
      notificationService.sendNotification = async () => { notified += 1; };

      const res = createMockRes();
      await deleteAdminAuction(
        {
          params: { id: '507f1f77bcf86cd799439011' },
          body: { reason: 'Counterfeit item' },
          app: {
            get(key) {
              if (key !== 'io') return null;
              return {
                to() {
                  return {
                    emit(evt, data) { emitted = { evt, data }; },
                  };
                },
              };
            },
          },
        },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.equal(closedStatus, 'admin-terminated');
      assert.deepEqual(deletedBidFilter, { auctionId: '507f1f77bcf86cd799439011' });
      assert.equal(notified, 1);
      assert.equal(emitted.evt, 'auction_ended');
      assert.equal(emitted.data.reason, 'Counterfeit item');
      assert.equal(emitted.data.finalBid, 250);
      assert.equal(res.body.removalComplete, true);
      assert.equal(job.stage, 'completed');
      assert.equal(job.notificationSent, true);
    } finally {
      Auction.findById = origAuctionFind;
      Auction.updateOne = origAuctionUpdate;
      Auction.findByIdAndDelete = origAuctionDelete;
      Bid.deleteMany = origBidDel;
      AuctionRemovalJob.findOneAndUpdate = origAdvance;
      notificationService.sendNotification = originalNotification;
    }
  });

  test('deleteAdminAuction returns a retryable result when bid removal fails', async () => {
    const origAuctionFind = Auction.findById;
    const origAuctionUpdate = Auction.updateOne;
    const origAuctionDelete = Auction.findByIdAndDelete;
    const origBidDel = Bid.deleteMany;
    const origAdvance = AuctionRemovalJob.findOneAndUpdate;
    let auctionDeleted = false;
    let job = {
      auctionId: '507f1f77bcf86cd799439033',
      reason: 'Policy violation',
      auctionTitle: 'Lamp',
      sellerId: null,
      finalBid: 40,
      images: [],
      pendingImages: [],
      stage: 'started',
      notificationKey: 'auction-removed:507f1f77bcf86cd799439033',
      notificationSent: false,
    };

    try {
      Auction.findById = () => ({ async lean() { return {
        _id: '507f1f77bcf86cd799439033',
        title: 'Lamp',
        currentBid: 40,
        images: [],
        sellerId: null,
      }; } });
      Auction.updateOne = async () => ({});
      Auction.findByIdAndDelete = async () => { auctionDeleted = true; };
      AuctionRemovalJob.findOneAndUpdate = async (_filter, update) => {
        job = { ...job, ...(update.$set || update.$setOnInsert || {}) };
        return job;
      };
      Bid.deleteMany = async () => { throw new Error('write conflict'); };

      const res = createMockRes();
      await deleteAdminAuction(
        { params: { id: '507f1f77bcf86cd799439033' }, body: {} },
        res
      );

      // The listing stays unavailable for bidding and is not deleted yet.
      assert.equal(res.statusCode, 202);
      assert.equal(res.body.removalComplete, false);
      assert.equal(res.body.stage, 'auction-closed');
      assert.equal(auctionDeleted, false);
      assert.equal(job.stage, 'auction-closed');
      assert.match(job.lastError, /Bid removal failed/);
    } finally {
      Auction.findById = origAuctionFind;
      Auction.updateOne = origAuctionUpdate;
      Auction.findByIdAndDelete = origAuctionDelete;
      Bid.deleteMany = origBidDel;
      AuctionRemovalJob.findOneAndUpdate = origAdvance;
    }
  });

  test('terminateAuction rejects non-live auction and resolveDispute rejects non-open dispute', async () => {
    const origAuctionUpdate = Auction.findOneAndUpdate;
    const origAuctionFind = Auction.findById;
    const origDisputeUpdate = Dispute.findOneAndUpdate;
    const origDisputeFind = Dispute.findById;

    try {
      Auction.findOneAndUpdate = async () => null;
      Auction.findById = () => ({
        select() { return this; },
        async lean() { return { status: 'completed' }; },
      });

      const termRes = createMockRes();
      await terminateAuction({ params: { id: '507f1f77bcf86cd799439011' }, body: {} }, termRes);
      assert.equal(termRes.statusCode, 400);

      Dispute.findOneAndUpdate = () => ({ async populate() { return null; } });
      Dispute.findById = () => ({
        select() { return this; },
        async lean() { return { status: 'resolved' }; },
      });

      const dispRes = createMockRes();
      await resolveDispute(
        { params: { id: '507f1f77bcf86cd799439011' }, body: { status: 'resolved' } },
        dispRes
      );
      assert.equal(dispRes.statusCode, 400);
    } finally {
      Auction.findOneAndUpdate = origAuctionUpdate;
      Auction.findById = origAuctionFind;
      Dispute.findOneAndUpdate = origDisputeUpdate;
      Dispute.findById = origDisputeFind;
    }
  });

  test('getUsers excludes OTP hashes and attempts from projection', async () => {
    const origFind = User.find;
    const origCount = User.countDocuments;
    let capturedSelect = '';

    try {
      User.find = () => ({
        select(sel) {
          capturedSelect = sel;
          return this;
        },
        sort() { return this; },
        skip() { return this; },
        limit() { return this; },
        async lean() { return [{ _id: 'u1', email: 'u@example.com' }]; },
      });
      User.countDocuments = async () => 1;

      const res = createMockRes();
      await getUsers({ query: {} }, res);

      assert.equal(res.statusCode, 200);
      assert.ok(capturedSelect.includes('-loginOtpHash'));
      assert.ok(capturedSelect.includes('-emailVerificationOtpHash'));
      assert.ok(capturedSelect.includes('-otpAttempts'));
    } finally {
      User.find = origFind;
      User.countDocuments = origCount;
    }
  });

  test('suspendUser persists suspension, bumps tokenVersion, and disconnects active sockets', async () => {
    const origFindByIdAndUpdate = User.findByIdAndUpdate;
    let capturedUpdate = null;
    let capturedOptions = null;
    let capturedSelect = '';
    let disconnectedRoom = null;

    try {
      User.findByIdAndUpdate = (id, update, options) => {
        capturedUpdate = update;
        capturedOptions = options;
        return {
          select(sel) {
            capturedSelect = sel;
            return this;
          },
          then(resolve) {
            return Promise.resolve({
              _id: id,
              email: 'target@example.com',
              isSuspended: true,
              tokenVersion: 4,
            }).then(resolve);
          },
        };
      };

      const res = createMockRes();
      await suspendUser(
        {
          params: { id: '507f1f77bcf86cd799439011' },
          user: { _id: '507f1f77bcf86cd799439000' },
          app: {
            get(key) {
              if (key !== 'io') return null;
              return {
                in(room) {
                  disconnectedRoom = room;
                  return { disconnectSockets() {} };
                },
              };
            },
          },
        },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.deepEqual(capturedUpdate, { $set: { isSuspended: true }, $inc: { tokenVersion: 1 } });
      assert.deepEqual(capturedOptions, { new: true });
      assert.equal(disconnectedRoom, 'user:507f1f77bcf86cd799439011');
      assert.ok(capturedSelect.includes('-passwordHash'));
      assert.ok(capturedSelect.includes('-loginOtpHash'));
      assert.equal(res.body.user.passwordHash, undefined);
      assert.equal(res.body.user.isSuspended, true);
    } finally {
      User.findByIdAndUpdate = origFindByIdAndUpdate;
    }
  });

  test('suspendUser refuses to suspend the requesting admin and rejects unknown users', async () => {
    const origFindByIdAndUpdate = User.findByIdAndUpdate;
    let lookupCount = 0;

    try {
      User.findByIdAndUpdate = () => {
        lookupCount += 1;
        return {
          select() { return this; },
          then(resolve) { return Promise.resolve(null).then(resolve); },
        };
      };

      const selfRes = createMockRes();
      await suspendUser(
        {
          params: { id: '507f1f77bcf86cd799439011' },
          user: { _id: '507f1f77bcf86cd799439011' },
        },
        selfRes
      );
      assert.equal(selfRes.statusCode, 400);
      assert.equal(lookupCount, 0);

      const missingRes = createMockRes();
      await suspendUser(
        {
          params: { id: '507f1f77bcf86cd799439012' },
          user: { _id: '507f1f77bcf86cd799439000' },
        },
        missingRes
      );
      assert.equal(missingRes.statusCode, 404);
      assert.equal(lookupCount, 1);
    } finally {
      User.findByIdAndUpdate = origFindByIdAndUpdate;
    }
  });

  test('reactivateUser clears suspension and returns the safe user profile', async () => {
    const origFindByIdAndUpdate = User.findByIdAndUpdate;
    let capturedUpdate = null;
    let capturedSelect = '';

    try {
      User.findByIdAndUpdate = (id, update) => {
        capturedUpdate = update;
        return {
          select(sel) {
            capturedSelect = sel;
            return this;
          },
          then(resolve) {
            return Promise.resolve({
              _id: id,
              email: 'target@example.com',
              isSuspended: false,
            }).then(resolve);
          },
        };
      };

      const res = createMockRes();
      await reactivateUser(
        { params: { id: '507f1f77bcf86cd799439013' } },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.deepEqual(capturedUpdate, { $set: { isSuspended: false } });
      assert.ok(capturedSelect.includes('-passwordHash'));
      assert.ok(capturedSelect.includes('-otpAttempts'));
      assert.equal(res.body.user.isSuspended, false);
      assert.equal(res.body.user.passwordHash, undefined);
    } finally {
      User.findByIdAndUpdate = origFindByIdAndUpdate;
    }
  });

  test('createDispute returns 403 when reporter is neither seller nor bidder', async () => {
    const origAuctionFindById = Auction.findById;
    const origBidExists = Bid.exists;

    try {
      Auction.findById = async () => ({
        _id: '507f1f77bcf86cd799439011',
        title: 'Test Auction',
        sellerId: '507f1f77bcf86cd799439022',
      });
      Bid.exists = async () => null;

      const res = createMockRes();
      await createDispute(
        {
          user: { _id: '507f1f77bcf86cd799439099', id: '507f1f77bcf86cd799439099' },
          body: {
            auctionId: '507f1f77bcf86cd799439011',
            reason: 'fraud',
            description: 'Non-participant attempting to file dispute',
          },
        },
        res,
        (e) => { throw e; }
      );

      assert.equal(res.statusCode, 403);
    } finally {
      Auction.findById = origAuctionFindById;
      Bid.exists = origBidExists;
    }
  });
});
