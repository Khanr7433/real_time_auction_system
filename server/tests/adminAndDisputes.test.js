import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import User from '../src/models/User.js';
import { Auction } from '../src/models/Auction.js';
import { Bid } from '../src/models/Bid.js';
import { Dispute } from '../src/models/Dispute.js';
import { AuctionRemovalJob } from '../src/models/AuctionRemovalJob.js';
import { updateProfile } from '../src/controllers/user.controller.js';
import { createDispute } from '../src/controllers/dispute.controller.js';
import {
  getAnalytics,
  getUsers,
  getAdminAuctions,
  deleteAdminAuction,
  terminateAuction,
  resolveDispute,
  suspendUser,
  reactivateUser,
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

  test('deleteAdminAuction deletes related bids and emits supplied reason', async () => {
    const origFindDel = Auction.findByIdAndDelete;
    const origBidDel = Bid.deleteMany;
    const origAuctionFind = Auction.findById;
    const origAuctionUpdate = Auction.findByIdAndUpdate;
    const origRemovalJobFind = AuctionRemovalJob.findOne;
    const origRemovalJobCreate = AuctionRemovalJob.create;
    let deletedBidFilter = null;
    let emitted = null;

    try {
      const mockAuction = {
        _id: '507f1f77bcf86cd799439011',
        title: 'Watch',
        currentBid: 250,
        images: [],
        sellerId: null,
        status: 'live',
        description: 'A watch',
        endTime: new Date(),
      };
      
      Auction.findById = async () => mockAuction;
      Auction.findByIdAndDelete = async () => mockAuction;
      Auction.findByIdAndUpdate = async () => mockAuction;
      Bid.deleteMany = async (f) => { deletedBidFilter = f; };
      AuctionRemovalJob.findOne = async () => null;
      AuctionRemovalJob.create = async (job) => {
        const mockJob = {
          ...job,
          save: async () => mockJob,
          toObject: () => job,
          progress: job.progress,
          notificationKeys: [],
          imageUrls: [],
          sellerId: job.sellerId,
          listingSnapshot: job.listingSnapshot,
        };
        return mockJob;
      };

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
      assert.deepEqual(deletedBidFilter, { auctionId: '507f1f77bcf86cd799439011' });
      assert.equal(emitted.evt, 'auction_ended');
      assert.equal(emitted.data.reason, 'Counterfeit item');
      assert.equal(emitted.data.finalBid, 250);
    } finally {
      Auction.findByIdAndDelete = origFindDel;
      Bid.deleteMany = origBidDel;
      Auction.findById = origAuctionFind;
      Auction.findByIdAndUpdate = origAuctionUpdate;
      AuctionRemovalJob.findOne = origRemovalJobFind;
      AuctionRemovalJob.create = origRemovalJobCreate;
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

  test('suspendUser returns safe user projection and increments tokenVersion', async () => {
    const origFindByIdUpdate = User.findByIdAndUpdate;
    let ioDisconnected = false;

    try {
      const mockUser = {
        _id: '507f1f77bcf86cd799439011',
        email: 'suspended@example.com',
        displayName: 'Suspended User',
        role: 'user',
        isSuspended: true,
        tokenVersion: 2,
        passwordHash: 'should-be-excluded',
        resetPasswordToken: 'should-be-excluded',
        resetPasswordExpires: 'should-be-excluded',
        emailVerificationOtpHash: 'should-be-excluded',
        emailVerificationOtpExpires: 'should-be-excluded',
        loginOtpHash: 'should-be-excluded',
        loginOtpExpires: 'should-be-excluded',
        otpAttempts: 'should-be-excluded',
      };
      
      User.findByIdAndUpdate = (id, update, options) => {
        assert.ok(update.$inc?.tokenVersion === 1, 'tokenVersion should be incremented');
        return {
          select: (projection) => {
            // Simulate the select projection by removing sensitive fields
            const excluded = projection.split(' ').filter(f => f.startsWith('-')).map(f => f.slice(1));
            const result = { ...mockUser };
            excluded.forEach(field => delete result[field]);
            return Promise.resolve(result);
          }
        };
      };

      const res = createMockRes();
      await suspendUser(
        {
          params: { id: '507f1f77bcf86cd799439011' },
          user: { _id: 'admin-1', toString() { return 'admin-1'; } },
          app: {
            get(key) {
              if (key !== 'io') return null;
              return {
                in() {
                  return {
                    disconnectSockets() { ioDisconnected = true; },
                  };
                },
              };
            },
          },
        },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.ok(res.body.user);
      assert.equal(res.body.user.isSuspended, true);
      assert.ok(!res.body.user.passwordHash, 'passwordHash should be excluded');
      assert.ok(!res.body.user.resetPasswordToken, 'resetPasswordToken should be excluded');
      assert.ok(!res.body.user.resetPasswordExpires, 'resetPasswordExpires should be excluded');
      assert.ok(!res.body.user.emailVerificationOtpHash, 'emailVerificationOtpHash should be excluded');
      assert.ok(!res.body.user.emailVerificationOtpExpires, 'emailVerificationOtpExpires should be excluded');
      assert.ok(!res.body.user.loginOtpHash, 'loginOtpHash should be excluded');
      assert.ok(!res.body.user.loginOtpExpires, 'loginOtpExpires should be excluded');
      assert.ok(!res.body.user.otpAttempts, 'otpAttempts should be excluded');
      assert.ok(ioDisconnected, 'sockets should be disconnected');
    } finally {
      User.findByIdAndUpdate = origFindByIdUpdate;
    }
  });

  test('reactivateUser returns safe user projection without sensitive fields', async () => {
    const origFindByIdUpdate = User.findByIdAndUpdate;

    try {
      const mockUser = {
        _id: '507f1f77bcf86cd799439011',
        email: 'reactivated@example.com',
        displayName: 'Reactivated User',
        role: 'user',
        isSuspended: false,
        tokenVersion: 1,
        passwordHash: 'should-be-excluded',
        resetPasswordToken: 'should-be-excluded',
        resetPasswordExpires: 'should-be-excluded',
        emailVerificationOtpHash: 'should-be-excluded',
        emailVerificationOtpExpires: 'should-be-excluded',
        loginOtpHash: 'should-be-excluded',
        loginOtpExpires: 'should-be-excluded',
        otpAttempts: 'should-be-excluded',
      };
      
      User.findByIdAndUpdate = (id, update, options) => {
        return {
          select: (projection) => {
            const excluded = projection.split(' ').filter(f => f.startsWith('-')).map(f => f.slice(1));
            const result = { ...mockUser };
            excluded.forEach(field => delete result[field]);
            return Promise.resolve(result);
          }
        };
      };

      const res = createMockRes();
      await reactivateUser(
        {
          params: { id: '507f1f77bcf86cd799439011' },
        },
        res
      );

      assert.equal(res.statusCode, 200);
      assert.ok(res.body.user);
      assert.equal(res.body.user.isSuspended, false);
      assert.ok(!res.body.user.passwordHash, 'passwordHash should be excluded');
      assert.ok(!res.body.user.resetPasswordToken, 'resetPasswordToken should be excluded');
      assert.ok(!res.body.user.resetPasswordExpires, 'resetPasswordExpires should be excluded');
      assert.ok(!res.body.user.emailVerificationOtpHash, 'emailVerificationOtpHash should be excluded');
      assert.ok(!res.body.user.emailVerificationOtpExpires, 'emailVerificationOtpExpires should be excluded');
      assert.ok(!res.body.user.loginOtpHash, 'loginOtpHash should be excluded');
      assert.ok(!res.body.user.loginOtpExpires, 'loginOtpExpires should be excluded');
      assert.ok(!res.body.user.otpAttempts, 'otpAttempts should be excluded');
    } finally {
      User.findByIdAndUpdate = origFindByIdUpdate;
    }
  });

  test('suspendUser and reactivateUser reject self-suspend and invalid ID', async () => {
    const res1 = createMockRes();
    await suspendUser(
      {
        params: { id: 'invalid-id' },
        user: { _id: 'admin-1', toString() { return 'admin-1'; } },
      },
      res1
    );
    assert.equal(res1.statusCode, 400);

    const res2 = createMockRes();
    await suspendUser(
      {
        params: { id: '507f1f77bcf86cd799439011' },
        user: { _id: '507f1f77bcf86cd799439011', toString() { return '507f1f77bcf86cd799439011'; } },
      },
      res2
    );
    assert.equal(res2.statusCode, 400);

    const res3 = createMockRes();
    await reactivateUser(
      {
        params: { id: 'invalid-id' },
      },
      res3
    );
    assert.equal(res3.statusCode, 400);
  });
});
