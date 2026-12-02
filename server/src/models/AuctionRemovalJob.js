import mongoose from 'mongoose';

const auctionRemovalJobSchema = new mongoose.Schema(
  {
    auctionId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      unique: true,
      index: true,
    },
    reason: {
      type: String,
      required: true,
    },
    sellerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    sellerSnapshot: {
      displayName: String,
      email: String,
      avatar: String,
    },
    listingSnapshot: {
      title: String,
      description: String,
      images: [String],
      currentBid: Number,
      status: String,
      endTime: Date,
    },
    imageUrls: [{
      type: String,
    }],
    notificationKeys: [{
      type: String,
      unique: true,
      sparse: true,
    }],
    progress: {
      stage: {
        type: String,
        enum: ['initialized', 'bids_deleted', 'auction_deleted', 'media_cleanup', 'notifications_completed', 'completed', 'failed'],
        default: 'initialized',
      },
      errors: [{
        stage: String,
        message: String,
        timestamp: { type: Date, default: Date.now },
      }],
      pendingMedia: [String],
      completedAt: Date,
    },
  },
  {
    timestamps: true,
  }
);

export const AuctionRemovalJob = mongoose.model('AuctionRemovalJob', auctionRemovalJobSchema);
export default AuctionRemovalJob;