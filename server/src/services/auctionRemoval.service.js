import { AuctionRemovalJob } from '../models/AuctionRemovalJob.js';
import { Auction } from '../models/Auction.js';
import { Bid } from '../models/Bid.js';
import notificationService from './notification.service.js';
import auctionTimerService from './auctionTimer.service.js';
import { cleanupStoredImages } from '../utils/validation.js';

// Completed jobs stay long enough for an admin to observe the result before cleanup.
const COMPLETED_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function removalNotificationKey(auctionId) {
  return `auction-removed:${auctionId.toString()}`;
}

/**
 * Creates the durable removal job before destructive work starts. The unique
 * auctionId key makes a repeated request reuse the existing operation.
 */
export async function beginAuctionRemoval({ auctionId, reason }) {
  const auction = await Auction.findById(auctionId).lean();
  if (!auction) {
    const existingJob = await AuctionRemovalJob.findOne({ auctionId }).lean();
    return { auction: null, job: existingJob };
  }

  const job = await AuctionRemovalJob.findOneAndUpdate(
    { auctionId },
    {
      $setOnInsert: {
        auctionId,
        reason,
        auctionTitle: auction.title || '',
        sellerId: auction.sellerId || null,
        finalBid: auction.currentBid || 0,
        images: Array.isArray(auction.images) ? auction.images : [],
        pendingImages: Array.isArray(auction.images) ? auction.images : [],
        notificationKey: removalNotificationKey(auctionId),
        stage: 'started',
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  return { auction, job };
}

async function advanceJob(auctionId, update) {
  return AuctionRemovalJob.findOneAndUpdate({ auctionId }, { $set: update }, { new: true });
}

/**
 * Runs the removal stages in order, persisting progress after each step so a
 * retry resumes instead of repeating completed work.
 */
export async function runAuctionRemoval(job) {
  const auctionId = job.auctionId;
  let current = job;

  // 1. Prevent further bidding before anything is deleted.
  if (['started', 'auction-closed'].includes(current.stage)) {
    await Auction.updateOne(
      { _id: auctionId, status: { $ne: 'admin-terminated' } },
      { $set: { status: 'admin-terminated' } }
    );
    current = await advanceJob(auctionId, { stage: 'auction-closed', lastError: '' });
  }

  // 2. Remove bid records. Repeating this is safe because the filter matches nothing.
  if (current.stage === 'auction-closed') {
    try {
      await Bid.deleteMany({ auctionId });
    } catch (err) {
      await advanceJob(auctionId, { lastError: `Bid removal failed: ${err.message}` });
      return { complete: false, stage: 'auction-closed', pendingImages: current.pendingImages, error: 'Bids could not be removed. Retry to finish removal.' };
    }
    current = await advanceJob(auctionId, { stage: 'bids-removed', lastError: '' });
  }

  // 3. Remove the listing itself.
  if (current.stage === 'bids-removed') {
    try {
      await Auction.findByIdAndDelete(auctionId);
    } catch (err) {
      await advanceJob(auctionId, { lastError: `Auction removal failed: ${err.message}` });
      return { complete: false, stage: 'bids-removed', pendingImages: current.pendingImages, error: 'Listing could not be removed. Retry to finish removal.' };
    }
    auctionTimerService.warningSent.delete(auctionId.toString());
    current = await advanceJob(auctionId, { stage: 'auction-removed', lastError: '' });
  }

  // 4. Clean up stored media; keep failures for the next attempt.
  if (current.stage === 'auction-removed' || current.stage === 'media-pending') {
    const { failed } = await cleanupStoredImages(current.pendingImages);
    current = await advanceJob(auctionId, {
      stage: failed.length > 0 ? 'media-pending' : 'completed',
      pendingImages: failed,
      lastError: failed.length > 0 ? `${failed.length} image(s) could not be deleted.` : '',
    });
  }

  // 5. Notify the seller once, keyed by the job so retries do not duplicate it.
  if (current.stage === 'completed' && !current.notificationSent) {
    if (current.sellerId) {
      try {
        await notificationService.sendNotification({
          userId: current.sellerId,
          type: 'system',
          title: 'Listing Removed by Moderator',
          message: `Your listing "${current.auctionTitle}" was removed by an administrator. Reason: ${current.reason}.`,
          data: {
            auctionId: auctionId.toString(),
            auctionTitle: current.auctionTitle,
            notificationKey: current.notificationKey,
          },
          notificationKey: current.notificationKey,
        });
      } catch (err) {
        await advanceJob(auctionId, { lastError: `Notification failed: ${err.message}` });
        return { complete: false, stage: 'completed', pendingImages: [], error: 'Seller notification failed. Retry to finish removal.' };
      }
    }

    current = await advanceJob(auctionId, {
      notificationSent: true,
      completedAt: new Date(),
      purgeAt: new Date(Date.now() + COMPLETED_JOB_RETENTION_MS),
      lastError: '',
    });
  }

  const complete = current.stage === 'completed' && current.notificationSent;
  return {
    complete,
    stage: current.stage,
    pendingImages: current.pendingImages || [],
    finalBid: current.finalBid,
    error: complete ? null : 'Removal is incomplete. Retry to finish cleanup.',
  };
}
