import mongoose from 'mongoose';

const REMOVAL_STAGES = [
  'started',
  'auction-closed',
  'bids-removed',
  'auction-removed',
  'media-pending',
  'completed',
];

const auctionRemovalJobSchema = new mongoose.Schema(
  {
    auctionId: {
      type: mongoose.Schema.Types.ObjectId,
      required: [true, 'Auction reference is required'],
      unique: true,
    },
    reason: {
      type: String,
      default: '',
      trim: true,
    },
    // Snapshot taken before destructive work so retries keep the original details.
    auctionTitle: {
      type: String,
      default: '',
      trim: true,
    },
    sellerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    finalBid: {
      type: Number,
      default: 0,
    },
    images: {
      type: [String],
      default: [],
    },
    pendingImages: {
      type: [String],
      default: [],
    },
    stage: {
      type: String,
      enum: REMOVAL_STAGES,
      default: 'started',
      index: true,
    },
    notificationKey: {
      type: String,
      default: null,
    },
    notificationSent: {
      type: Boolean,
      default: false,
    },
    lastError: {
      type: String,
      default: '',
    },
    completedAt: {
      type: Date,
      default: null,
    },
    // Completed jobs expire eventually; retries only matter while they exist.
    purgeAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

auctionRemovalJobSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

export const REMOVAL_JOB_STAGES = REMOVAL_STAGES;
export const AuctionRemovalJob = mongoose.model('AuctionRemovalJob', auctionRemovalJobSchema);
export default AuctionRemovalJob;
