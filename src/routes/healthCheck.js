import axios from "axios";
import dotenv from "dotenv";
import express from "express";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import { getOverpassEndpoints, queryOverpass } from "../services/overpass.js";

dotenv.config();

const router = express.Router();
const probeTimeoutMs = 10000;
const environmentKeys = [
  "PORT",
  "MONGO_URI",
  "JWT_SECRET",
  "CRON_SECRET",
  "BLOB_READ_WRITE_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "AI_API_KEY",
  "AI_PROVIDER",
  "AI_MODEL",
  "AI_BASE_URL",
  "EXPERIENCE_AI_MODEL",
  "NARRATION_AI_MODEL",
  "TTS_PROVIDER",
  "TTS_MODEL",
  "TTS_API_KEY",
  "TTS_BASE_URL",
  "TTS_VOICE",
  "ELEVENLABS_API_KEY",
  "ELEVENLABS_VOICE_ID",
  "ELEVENLABS_BASE_URL",
  "GCS_BUCKET_NAME",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "OSM_NOMINATIM_URL",
  "OSM_OVERPASS_URL",
  "OSM_OVERPASS_URLS",
  "OSM_CONTACT_EMAIL",
  "GOOGLE_CLIENT_IDS",
  "APPLE_CLIENT_IDS",
  "REVENUECAT_SECRET_API_KEY",
  "REVENUECAT_WEBHOOK_AUTH",
];

const makeCheck = async (callback) => {
  const startedAt = Date.now();
  try {
    await callback();
    return { status: "ok", durationMs: Date.now() - startedAt };
  } catch (error) {
    const errorCode = error?.response?.status
      ? `HTTP_${error.response.status}`
      : /^[A-Z0-9_]+$/.test(error?.code || "")
        ? error.code
        : "PROBE_FAILED";
    return { status: "error", durationMs: Date.now() - startedAt, errorCode };
  }
};

const checkNominatim = async () => {
  const response = await axios.get(
    process.env.OSM_NOMINATIM_URL || "https://nominatim.openstreetmap.org/reverse",
    {
      params: { lat: 51.5072, lon: -0.1276, format: "jsonv2" },
      headers: {
        "User-Agent": `TripTales/1.0${process.env.OSM_CONTACT_EMAIL ? ` (${process.env.OSM_CONTACT_EMAIL})` : ""}`,
      },
      timeout: probeTimeoutMs,
    },
  );
  if (!response.data || typeof response.data !== "object") {
    throw new Error("Nominatim returned an invalid response");
  }
};

// Probes every configured Overpass server at once. Tour discovery tries them in order, so the
// check passes when at least one works; each server's result is listed under `servers`.
const checkOverpass = async () => {
  const startedAt = Date.now();
  const servers = await Promise.all(
    getOverpassEndpoints().map(async (endpoint) => {
      const serverStartedAt = Date.now();
      try {
        await queryOverpass("[out:json][timeout:5];node(1);out;", { timeoutMs: probeTimeoutMs, endpoints: [endpoint] });
        return { host: new URL(endpoint).host, status: "ok", durationMs: Date.now() - serverStartedAt };
      } catch (error) {
        return {
          host: new URL(endpoint).host,
          status: "error",
          durationMs: Date.now() - serverStartedAt,
          errorCode: error.attempts?.[0]?.error?.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40) || "PROBE_FAILED",
        };
      }
    }),
  );
  return {
    status: servers.some((server) => server.status === "ok") ? "ok" : "error",
    durationMs: Date.now() - startedAt,
    servers,
  };
};

const checkResend = async () => {
  const response = await axios.get("https://api.resend.com/domains", {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    timeout: probeTimeoutMs,
  });
  if (!response.data || !Array.isArray(response.data.data)) {
    throw new Error("Resend returned an invalid response");
  }
};

const getChecks = async () => {
  const checks = {};
  const missingRequired = ["MONGO_URI", "JWT_SECRET"].filter(
    (key) => !process.env[key],
  );

  checks.requiredConfiguration = missingRequired.length
    ? { status: "error", missing: missingRequired }
    : { status: "ok" };
  const emailCheck =
    process.env.RESEND_API_KEY && process.env.EMAIL_FROM
      ? makeCheck(checkResend)
      : Promise.resolve(null);
  const [database, nominatim, overpass, email] = await Promise.all([
    makeCheck(async () => {
      await connectDB();
      await mongoose.connection.db.admin().ping();
    }),
    makeCheck(checkNominatim),
    checkOverpass(),
    emailCheck,
  ]);
  checks.database = database;
  checks.textGeneration = {
    status: "skipped",
    reason: "Live AI requests are disabled on the public health endpoint",
  };
  checks.speechSynthesis = {
    status: "skipped",
    reason: "Live speech requests are disabled on the public health endpoint",
  };
  checks.blobStorage = process.env.BLOB_READ_WRITE_TOKEN
    ? { status: "ok", verification: "token_configured_only" }
    : { status: "error", errorCode: "BLOB_READ_WRITE_TOKEN_MISSING" };
  checks.nominatim = nominatim;
  checks.overpass = overpass;

  if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) {
    checks.email = email;
  } else if (process.env.RESEND_API_KEY || process.env.EMAIL_FROM) {
    checks.email = {
      status: "error",
      errorCode: "RESEND_CONFIGURATION_INCOMPLETE",
      missing: [
        ...(!process.env.RESEND_API_KEY ? ["RESEND_API_KEY"] : []),
        ...(!process.env.EMAIL_FROM ? ["EMAIL_FROM"] : []),
      ],
    };
  } else {
    checks.email = { status: "skipped", reason: "Email integration is not configured" };
  }

  checks.googleCloudStorage = {
    status: "not_used",
    reason: "This backend does not currently use Google Cloud Storage",
  };
  return checks;
};

router.get("/", async (req, res) => {
  const checks = await getChecks();
  const environment = Object.fromEntries(
    [...environmentKeys, ...Object.keys(process.env).filter((key) => key.startsWith("TTS_VOICE_"))]
      .filter((key, index, keys) => keys.indexOf(key) === index)
      .map((key) => [key, process.env[key] ? "configured" : "missing"]),
  );
  const healthy = Object.values(checks).every(
    ({ status }) => status === "ok" || status === "skipped" || status === "not_used",
  );

  return res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    checkedAt: new Date().toISOString(),
    checks,
    environment,
  });
});

export default router;
