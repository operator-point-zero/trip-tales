import { createRemoteJWKSet, jwtVerify } from "jose";

// Google and Apple publish the public keys that sign their ID tokens.
// jose caches these key sets and refreshes them when the providers rotate keys.
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const appleKeys = createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys"));

/** Thrown when the server is missing the client-ID settings needed to verify a token. */
export class IdentityConfigError extends Error {}

/** Thrown when a submitted ID token is missing, forged, expired, or issued for another app. */
export class InvalidIdentityTokenError extends Error {}

const listFromEnv = (name) =>
  (process.env[name] || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

const isTrue = (value) => value === true || value === "true";

async function verify(idToken, keys, { issuer, audienceEnv }) {
  const audience = listFromEnv(audienceEnv);
  if (audience.length === 0) {
    throw new IdentityConfigError(`${audienceEnv} is not configured`);
  }
  if (typeof idToken !== "string" || !idToken) {
    throw new InvalidIdentityTokenError("An ID token is required");
  }

  try {
    const { payload } = await jwtVerify(idToken, keys, {
      issuer,
      audience,
      algorithms: ["RS256", "ES256"],
    });
    if (typeof payload.sub !== "string" || !payload.sub) {
      throw new InvalidIdentityTokenError("The ID token has no subject");
    }
    return payload;
  } catch (error) {
    if (error instanceof InvalidIdentityTokenError) throw error;
    throw new InvalidIdentityTokenError("The ID token could not be verified", { cause: error });
  }
}

/**
 * Verifies a Google Sign-In ID token and returns the identity it proves.
 * GOOGLE_CLIENT_IDS lists every OAuth client ID the app signs in with (Android/web and iOS).
 */
export async function verifyGoogleIdToken(idToken) {
  const payload = await verify(idToken, googleKeys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audienceEnv: "GOOGLE_CLIENT_IDS",
  });
  return {
    subject: payload.sub,
    email: typeof payload.email === "string" ? payload.email : null,
    emailVerified: isTrue(payload.email_verified),
    name: typeof payload.name === "string" ? payload.name : null,
    picture: typeof payload.picture === "string" ? payload.picture : null,
  };
}

/**
 * Verifies a Sign in with Apple identity token and returns the identity it proves.
 * APPLE_CLIENT_IDS lists the app's bundle ID (and Services ID, if web sign-in is used).
 */
export async function verifyAppleIdToken(idToken) {
  const payload = await verify(idToken, appleKeys, {
    issuer: "https://appleid.apple.com",
    audienceEnv: "APPLE_CLIENT_IDS",
  });
  return {
    subject: payload.sub,
    email: typeof payload.email === "string" ? payload.email : null,
    emailVerified: isTrue(payload.email_verified),
    // Apple never puts the user's name in the token; the app receives it once, on first sign-in.
    name: null,
    picture: null,
  };
}
