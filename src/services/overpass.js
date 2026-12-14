import axios from "axios";

// Public Overpass instances with worldwide data, tried in this order.
// See https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances
const DEFAULT_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

export const overpassUserAgent = () =>
  `TripTales/1.0${process.env.OSM_CONTACT_EMAIL ? ` (${process.env.OSM_CONTACT_EMAIL})` : ""}`;

/**
 * The Overpass servers to try, in order. OSM_OVERPASS_URLS (comma-separated) replaces the list;
 * otherwise OSM_OVERPASS_URL, if set, is tried first, followed by the public defaults.
 */
export function getOverpassEndpoints() {
  const configuredList = (process.env.OSM_OVERPASS_URLS || "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  const endpoints = configuredList.length
    ? configuredList
    : [process.env.OSM_OVERPASS_URL?.trim(), ...DEFAULT_ENDPOINTS].filter(Boolean);
  return [...new Set(endpoints)];
}

/** A query error (HTTP 400) would fail on every server, so it is not retried elsewhere. */
const isQueryError = (error) => error?.response?.status === 400;

const describeFailure = (error) =>
  error?.response?.status ? `HTTP_${error.response.status}` : error?.code || error?.message || "FAILED";

/**
 * Sends an Overpass QL query to each server in turn until one returns usable JSON.
 * A server counts as failed when it times out, refuses the connection, returns a non-2xx status,
 * returns something other than JSON (Overpass reports server errors as HTML with status 200), or
 * reports a runtime error such as a query timeout (which can come back as partial results).
 *
 * @returns {{ data: object, endpoint: string, attempts: { endpoint: string, error: string }[] }}
 */
export async function queryOverpass(query, { timeoutMs = 20000, endpoints = getOverpassEndpoints() } = {}) {
  const attempts = [];

  for (const endpoint of endpoints) {
    try {
      const response = await axios.post(endpoint, `data=${encodeURIComponent(query)}`, {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": overpassUserAgent(),
        },
        timeout: timeoutMs,
        responseType: "json",
      });
      const data = response.data;
      if (!data || typeof data !== "object" || !Array.isArray(data.elements)) {
        throw Object.assign(new Error("Overpass returned a non-JSON response"), { code: "INVALID_RESPONSE" });
      }
      if (typeof data.remark === "string" && /runtime error/i.test(data.remark)) {
        throw Object.assign(new Error(data.remark), { code: "RUNTIME_ERROR" });
      }
      if (attempts.length) {
        console.warn(`Overpass succeeded on ${endpoint} after failures:`, attempts);
      }
      return { data, endpoint, attempts };
    } catch (error) {
      attempts.push({ endpoint, error: describeFailure(error) });
      if (isQueryError(error)) break;
    }
  }

  const error = new Error(
    `All Overpass servers failed: ${attempts.map((a) => `${new URL(a.endpoint).host} ${a.error}`).join("; ")}`,
  );
  error.code = "OVERPASS_UNAVAILABLE";
  error.attempts = attempts;
  throw error;
}
