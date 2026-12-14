import axios from "axios";
import mongoose from "mongoose";

/** Thrown when REVENUECAT_SECRET_API_KEY is not set. */
export class RevenueCatConfigError extends Error {}

/**
 * Fetches a customer's purchase record from RevenueCat. The app logs in to RevenueCat with the
 * MongoDB user ID, so that ID is the RevenueCat app user ID.
 */
export async function fetchSubscriber(appUserId) {
  const apiKey = process.env.REVENUECAT_SECRET_API_KEY;
  if (!apiKey) {
    throw new RevenueCatConfigError("REVENUECAT_SECRET_API_KEY is not configured");
  }
  const response = await axios.get(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    timeout: 15000,
  });
  return response.data?.subscriber || {};
}

const subscriptionStatusFor = (productId) => (/annual|year/i.test(productId) ? "annual" : "monthly");

/** Single-tour products are named `tour_<experienceId>`; older builds used the bare experience ID. */
export const tourIdFromProductId = (productId) => {
  const candidate = productId.startsWith("tour_") ? productId.slice("tour_".length) : productId;
  return mongoose.Types.ObjectId.isValid(candidate) && String(candidate).length === 24 ? candidate : null;
};

/**
 * Works out what a RevenueCat subscriber is entitled to right now:
 * the active subscription with the latest expiry (or free), and every purchased tour.
 */
export function deriveAccess(subscriber = {}, now = new Date()) {
  let subscription = { status: "free", expiryDate: null };

  for (const [productId, entry] of Object.entries(subscriber.subscriptions || {})) {
    if (!entry || entry.refunded_at || !entry.expires_date) continue;
    const expiryDate = new Date(entry.expires_date);
    if (Number.isNaN(expiryDate.getTime()) || expiryDate <= now) continue;
    if (!subscription.expiryDate || expiryDate > subscription.expiryDate) {
      subscription = { status: subscriptionStatusFor(productId), expiryDate };
    }
  }

  const tourIds = Object.entries(subscriber.non_subscriptions || {})
    .filter(([, purchases]) => Array.isArray(purchases) && purchases.length > 0)
    .map(([productId]) => tourIdFromProductId(productId))
    .filter(Boolean);

  return { subscription, tourIds: [...new Set(tourIds)] };
}

/**
 * Replaces the user's subscription with what RevenueCat reports and adds any purchased tours.
 * RevenueCat is the source of truth; nothing the app sends is used.
 */
export async function syncUserPurchases(user, now = new Date()) {
  const subscriber = await fetchSubscriber(user._id.toString());
  const { subscription, tourIds } = deriveAccess(subscriber, now);

  user.subscription = subscription;
  for (const tourId of tourIds) {
    if (!user.purchasedTours.some((id) => id.toString() === tourId)) {
      user.purchasedTours.push(tourId);
    }
  }
  await user.save();

  return { subscription, purchasedTours: user.purchasedTours };
}
