import express from 'express';
import User from "../../models/userModel/User.js";
import { verifyToken } from "../../middleware/authMiddleware.js";
import { RevenueCatConfigError, syncUserPurchases } from "../../services/revenueCat.js";

const router = express.Router();

/**
 * @route POST /api/purchases
 * @desc Refresh the signed-in user's subscription and purchased tours from RevenueCat.
 *       The app calls this after a purchase or restore. Fields in the request body are ignored:
 *       entitlements come only from RevenueCat, for the user named in the auth token.
 * @access Private (Authorization: Bearer <token>)
 */
router.post('/', verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const { subscription, purchasedTours } = await syncUserPurchases(user);

    return res.status(200).json({
      success: true,
      message: 'Purchases synced with RevenueCat',
      data: {
        subscriptionStatus: subscription.status,
        expiryDate: subscription.expiryDate,
        purchasedTours,
      },
    });
  } catch (error) {
    if (error instanceof RevenueCatConfigError) {
      console.error(error.message);
      return res.status(503).json({ success: false, message: 'Purchase verification is not available' });
    }
    console.error('Error syncing purchases:', error.message);
    return res.status(502).json({ success: false, message: 'Could not verify purchases. Please try again.' });
  }
});

/**
 * @route GET /api/purchases/verify/:userId
 * @desc Return the signed-in user's subscription and purchases, downgrading an expired subscription.
 * @access Private (Authorization: Bearer <token>); userId must be the signed-in user.
 */
router.get('/verify/:userId', verifyToken, async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ 
        success: false, 
        message: 'User not found' 
      });
    }

    let hasActiveSubscription = false;
    const now = new Date();
    let needsSave = false; // Track if we need to save

    if (user.subscription && user.subscription.status !== 'free') {
      if (user.subscription.expiryDate && new Date(user.subscription.expiryDate) > now) {
        hasActiveSubscription = true;
      } else {
        // Subscription expired
        user.subscription.status = 'free';
        user.subscription.expiryDate = null;
        needsSave = true;
        console.log(`User ${userId} subscription expired, downgraded to free.`);
      }
    }

    if (needsSave) {
      await user.save();
    }

    return res.status(200).json({
      success: true,
      data: {
        subscription: {
          status: user.subscription.status,
          isActive: hasActiveSubscription,
          expiryDate: user.subscription.expiryDate
        },
        purchasedTours: user.purchasedTours
      }
    });
  } catch (error) {
    console.error('Error verifying purchases:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error verifying purchases'
    });
  }
});

export default router;
