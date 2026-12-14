import express from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import User from '../../models/userModel/User.js';
import Transaction from '../../models/payments/transactions.js';
import { RevenueCatConfigError, syncUserPurchases } from '../../services/revenueCat.js';

const router = express.Router();

// Events that represent money changing hands, recorded in the Transaction collection.
const PAID_EVENT_TYPES = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE']);

const hasValidWebhookAuth = (header, expected) => {
  if (typeof header !== 'string') return false;
  const received = crypto.createHash('sha256').update(header).digest();
  const wanted = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(received, wanted);
};

async function recordTransaction(user, event) {
  const transactionId = event.transaction_id || event.id;
  const amount = Number(event.price);
  if (!PAID_EVENT_TYPES.has(event.type) || !transactionId || !Number.isFinite(amount)) return;

  const purchasedAt = Number.isFinite(event.purchased_at_ms) ? new Date(event.purchased_at_ms) : new Date();
  const isOneTime = event.type === 'NON_RENEWING_PURCHASE' || String(event.product_id).startsWith('tour_');

  // RevenueCat retries deliveries, so upsert by transaction ID instead of inserting twice.
  await Transaction.updateOne(
    { transactionId },
    {
      $setOnInsert: {
        transactionId,
        userId: user._id,
        productId: event.product_id || 'unknown',
        type: isOneTime ? 'one-time' : 'subscription',
        amount,
        transactionDate: purchasedAt,
      },
    },
    { upsert: true },
  );
}

/**
 * @route POST /api/payments/webhook
 * @desc RevenueCat webhook. RevenueCat must be configured to send the value of
 *       REVENUECAT_WEBHOOK_AUTH in the Authorization header. Each event triggers a fresh read of the
 *       customer from RevenueCat's API, so the payload itself is never trusted for entitlements.
 */
router.post('/webhook', async (req, res) => {
  const expectedAuth = process.env.REVENUECAT_WEBHOOK_AUTH;
  if (!expectedAuth) {
    console.error('REVENUECAT_WEBHOOK_AUTH is not configured');
    return res.status(500).json({ error: 'Webhook is not configured' });
  }
  if (!hasValidWebhookAuth(req.headers.authorization, expectedAuth)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const event = req.body?.event;
  if (!event || typeof event !== 'object') {
    return res.status(400).json({ error: 'Missing event' });
  }
  console.log(`RevenueCat webhook: ${event.type} (${event.id})`);

  if (event.type === 'TEST') {
    return res.status(200).json({ message: 'Test event received' });
  }

  // TRANSFER events move purchases between app user IDs and carry both sides instead of app_user_id.
  const appUserIds = [
    event.app_user_id,
    ...(Array.isArray(event.transferred_from) ? event.transferred_from : []),
    ...(Array.isArray(event.transferred_to) ? event.transferred_to : []),
  ].filter((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && id.length === 24);

  try {
    for (const appUserId of new Set(appUserIds)) {
      const user = await User.findById(appUserId);
      if (!user) {
        console.warn(`RevenueCat webhook: no user ${appUserId}`);
        continue;
      }
      await syncUserPurchases(user);
      if (appUserId === event.app_user_id) {
        await recordTransaction(user, event);
      }
    }
    return res.status(200).json({ message: 'Webhook processed' });
  } catch (error) {
    if (error instanceof RevenueCatConfigError) {
      console.error(error.message);
    } else {
      console.error('RevenueCat webhook processing error:', error.message);
    }
    // A non-2xx response makes RevenueCat retry the delivery later.
    return res.status(500).json({ error: 'Error processing webhook' });
  }
});

export default router;
