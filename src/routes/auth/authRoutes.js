// import express from "express";
// import User from "../../models/userModel/User.js";
// import { verifyToken } from "../../middleware/authMiddleware.js";
// import { sendEmail } from "../../services/emailService.js";

// const router = express.Router();

// // ✅ User Login / Signup
// router.post("/login", async (req, res) => {
//   try {
//     const { googleId, appleId, email, name, profPicUrl, authProvider, fcmToken } = req.body;

//     if (!email) return res.status(400).json({ error: "Email is required" });
//     if (!authProvider || !["google", "apple"].includes(authProvider)) {
//       return res.status(400).json({ error: "Valid authProvider (google or apple) is required" });
//     }
//     if ((authProvider === "google" && !googleId) || (authProvider === "apple" && !appleId)) {
//       return res.status(400).json({ error: `${authProvider}Id is required when using ${authProvider} authentication` });
//     }

//     const providerId = authProvider === "google" ? { googleId } : { appleId };
//     let user = await User.findOne(providerId);

//     if (!user) {
//       const existingUserWithEmail = await User.findOne({ email });

//       if (existingUserWithEmail) {
//         if (authProvider === "google" && !existingUserWithEmail.googleId) {
//           existingUserWithEmail.googleId = googleId;
//         } else if (authProvider === "apple" && !existingUserWithEmail.appleId) {
//           existingUserWithEmail.appleId = appleId;
//         }
//         existingUserWithEmail.authProvider = authProvider;
//         if (name) existingUserWithEmail.name = name;
//         if (profPicUrl) existingUserWithEmail.profPicUrl = profPicUrl;
//         if (fcmToken) existingUserWithEmail.fcmToken = fcmToken;

//         await existingUserWithEmail.save();
//         user = existingUserWithEmail;
//       } else {
//         user = new User({
//           email,
//           name: name || "",
//           profPicUrl: profPicUrl || "",
//           authProvider,
//           fcmToken: fcmToken || null,
//           ...(authProvider === "google" ? { googleId } : { appleId })
//         });
//         await user.save();

//         // ✅ Send Welcome Email
//         const welcomeHtml = `
//           <h2>Welcome to Our App, ${name || "User"}! 🎉</h2>
//           <p>We’re excited to have you onboard. Start exploring today!</p>
//           <p>Happy touring!</p>
//           <p>🚀 The Tour Guide Team</p>
//         `;
//         await sendEmail(email, "🎉 Welcome to Our App!", welcomeHtml);
//       }
//     } else {
//       // ✅ Update FCM token if user already exists
//       if (fcmToken && user.fcmToken !== fcmToken) {
//         user.fcmToken = fcmToken;
//         await user.save();
//       }
//     }

//     const token = jwt.sign(
//       { id: user._id, subscriptionStatus: user.subscriptionStatus },
//       process.env.JWT_SECRET,
//       { expiresIn: "7d" }
//     );

//     res.json({
//       token,
//       id: user._id,
//       email: user.email,
//       name: user.name,
//       profPicUrl: user.profPicUrl,
//       authProvider: user.authProvider,
//       subscriptionStatus: user.subscriptionStatus,
//       hasGoogleAuth: !!user.googleId,
//       hasAppleAuth: !!user.appleId
//     });

//   } catch (error) {
//     console.error("🚨 Login Error:", error);
//     res.status(500).json({ error: "Server error. Please try again later.", details: error.message });
//   }
// });

// // ✅ Delete User Account
// router.post("/delete-account", async (req, res) => {
//   try {
//     const { userId } = req.body;
//     if (!userId) return res.status(400).json({ error: "User ID is required" });

//     const user = await User.findByIdAndDelete(userId);
//     if (!user) return res.status(404).json({ error: "User not found" });

//     const deleteHtml = `
//       <h2>Goodbye, ${user.name || "User"} 😢</h2>
//       <p>We're sad to see you go. If you ever change your mind, you’re always welcome back!</p>
//       <p>Take care! 💙</p>
//       <p>🚀 The Tour Guide Team</p>
//     `;

//     try {
//       await sendEmail(user.email, "👋 Account Deletion Confirmation", deleteHtml);
//     } catch (emailErr) {
//       console.error("Failed to send deletion email:", emailErr);
//     }

//     res.json({ message: "Account deleted successfully" });
//   } catch (error) {
//     console.error("Error deleting account:", error);
//     res.status(500).json({ error: "Failed to delete account" });
//   }
// });


// export default router;

import express from "express";
import User from "../../models/userModel/User.js";
import { SignJWT } from "jose";
import { verifyToken } from "../../middleware/authMiddleware.js";
import { sendEmail } from "../../services/emailService.js";
import {
  InvalidIdentityTokenError,
  verifyAppleIdToken,
  verifyGoogleIdToken,
} from "../../services/identityTokens.js";

const router = express.Router();

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

const optionalString = (value, maxLength) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, maxLength) : null;

const optionalHttpUrl = (value) => {
  const url = optionalString(value, 2048);
  return url && /^https:\/\//i.test(url) ? url : null;
};

// User Login / Signup.
// The app sends the ID token it received from Google or Apple. The identity (provider user ID and
// email) is taken from that verified token, never from other request fields.
router.post("/login", async (req, res) => {
  try {
    const { authProvider, idToken, fcmToken } = req.body;

    if (!["google", "apple"].includes(authProvider)) {
      return res.status(400).json({ error: "Valid authProvider (google or apple) is required" });
    }
    if (typeof idToken !== "string" || !idToken) {
      return res.status(400).json({ error: "idToken is required" });
    }

    let identity;
    try {
      identity = authProvider === "google"
        ? await verifyGoogleIdToken(idToken)
        : await verifyAppleIdToken(idToken);
    } catch (error) {
      if (error instanceof InvalidIdentityTokenError) {
        return res.status(401).json({ error: "Sign-in could not be verified. Please sign in again." });
      }
      throw error;
    }

    const providerField = authProvider === "google" ? "googleId" : "appleId";
    // Apple sends the user's name to the app only on first sign-in; Google includes it in the token.
    const name = identity.name || optionalString(req.body.name, 200);
    const profPicUrl = identity.picture || optionalHttpUrl(req.body.profPicUrl);
    const newFcmToken = optionalString(fcmToken, 4096);

    let user = await User.findOne({ [providerField]: identity.subject });

    if (!user) {
      if (!identity.email) {
        return res.status(400).json({ error: "Your sign-in provider did not share an email address." });
      }
      if (!identity.emailVerified) {
        return res.status(403).json({ error: "Your email address must be verified with your sign-in provider." });
      }

      const existingUserWithEmail = await User.findOne({ email: identity.email });

      if (existingUserWithEmail) {
        // Link this provider only when the account has no identity from it yet. An account already
        // tied to a different Google or Apple user must not be taken over by matching the email.
        if (existingUserWithEmail[providerField]) {
          return res.status(409).json({
            error: "This email is already linked to a different account. Sign in with the account you used before.",
          });
        }
        existingUserWithEmail[providerField] = identity.subject;
        existingUserWithEmail.authProvider = authProvider;
        if (name) existingUserWithEmail.name = name;
        if (profPicUrl) existingUserWithEmail.profPicUrl = profPicUrl;
        if (newFcmToken) existingUserWithEmail.fcmToken = newFcmToken;

        await existingUserWithEmail.save();
        user = existingUserWithEmail;
      } else {
        user = new User({
          email: identity.email,
          name: name || "",
          profPicUrl: profPicUrl || "",
          authProvider,
          fcmToken: newFcmToken,
          [providerField]: identity.subject,
        });
        await user.save();

        const welcomeHtml = `
          <h2>Welcome to Our App, ${escapeHtml(name || "User")}! 🎉</h2>
          <p>We’re excited to have you onboard. Start exploring today!</p>
          <p>Happy touring!</p>
          <p>🚀 The Tour Guide Team</p>
        `;
        try {
          await sendEmail(identity.email, "🎉 Welcome to Our App!", welcomeHtml);
        } catch (emailError) {
          console.error("Failed to send welcome email:", emailError);
        }
      }
    } else if (newFcmToken && user.fcmToken !== newFcmToken) {
      user.fcmToken = newFcmToken;
      await user.save();
    }

    const token = await new SignJWT({
      id: user._id.toString(),
      subscriptionStatus: user.subscription?.status,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(new TextEncoder().encode(process.env.JWT_SECRET));

    res.json({
      token,
      id: user._id,
      email: user.email,
      name: user.name,
      profPicUrl: user.profPicUrl,
      authProvider: user.authProvider,
      subscriptionStatus: user.subscription?.status,
      hasGoogleAuth: !!user.googleId,
      hasAppleAuth: !!user.appleId
    });

  } catch (error) {
    console.error("🚨 Login Error:", error);
    res.status(500).json({ error: "Server error. Please try again later." });
  }
});

// Schedule the authenticated user's account for deletion after a 24-hour grace period.
router.post("/delete-account", verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("+deletionInProgress");
    if (!user) return res.status(404).json({ error: "User not found" });
    if (user.deletionInProgress) {
      return res.status(409).json({ error: "Account deletion is already in progress" });
    }

    if (user.scheduledDeletion) {
      return res.status(200).json({
        message: "Account deletion is already scheduled.",
        scheduledDeletion: user.scheduledDeletion,
      });
    }

    const deletionDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
    user.scheduledDeletion = deletionDate;
    await user.save();

    try {
      await sendEmail(
        user.email,
        "Account deletion scheduled",
        `<p>Your account is scheduled for deletion after a 24-hour grace period.</p><p>To keep your account, sign in and cancel deletion before ${deletionDate.toISOString()}.</p><p>This does not cancel subscriptions billed through Apple or Google; manage those in the store where you subscribed.</p>`
      );
    } catch (emailError) {
      console.error("Failed to send account deletion scheduling email:", emailError);
    }

    res.json({
      message: "Account scheduled for deletion in 24 hours.",
      scheduledDeletion: deletionDate,
      subscriptionNotice: "Deleting your account does not cancel subscriptions billed through Apple or Google. Cancel those through the store where you subscribed.",
    });
  } catch (error) {
    console.error("Error scheduling account deletion:", error);
    res.status(500).json({ error: "Failed to schedule account deletion" });
  }
});

// Cancel a scheduled deletion for the authenticated user during the grace period.
router.post("/cancel-delete-account", verifyToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("+deletionInProgress");
    if (!user) return res.status(404).json({ error: "User not found" });
    if (user.deletionInProgress) {
      return res.status(409).json({ error: "Account deletion is already in progress" });
    }

    if (!user.scheduledDeletion) {
      return res.status(400).json({ message: "No scheduled deletion found." });
    }
    if (user.scheduledDeletion <= new Date()) {
      return res.status(410).json({ error: "The deletion grace period has ended" });
    }

    const canceledUser = await User.findOneAndUpdate(
      {
        _id: req.user.id,
        scheduledDeletion: { $gt: new Date() },
        deletionInProgress: { $ne: true },
      },
      { $set: { scheduledDeletion: null } },
      { new: true }
    );
    if (!canceledUser) {
      return res.status(409).json({ error: "Account deletion could not be canceled because it has already started" });
    }

    res.json({ message: "Account deletion has been canceled." });
  } catch (error) {
    console.error("Error canceling account deletion:", error);
    res.status(500).json({ error: "Failed to cancel account deletion" });
  }
});

export default router;
