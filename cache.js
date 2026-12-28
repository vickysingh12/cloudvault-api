import Redis from "ioredis";

const primaryHost = process.env.VALKEY_PRIMARY_ENDPOINT?.replace(/:6379$/, "");
const readerHost = (process.env.VALKEY_READER_ENDPOINT || primaryHost)?.replace(/:6379$/, "");
const useTls = process.env.VALKEY_TLS !== "false"; // true by default for AWS ElastiCache

let writer = null;
let reader = null;

function createClient(host, label) {
  const client = new Redis({
    host,
    port: Number(process.env.VALKEY_PORT || 6379),
    tls: useTls ? {} : undefined,
    connectTimeout: 2000,      // Fail fast so API requests never stall
    maxRetriesPerRequest: 1,   // Don't retry endlessly on a cache miss
    enableOfflineQueue: false, // Reject immediately if disconnected (fail-open to DB)
    retryStrategy: (times) => Math.min(times * 200, 3000),
  });

  // Critical in Node.js: without an error listener, an unreachable cache crashes the process
  client.on("error", (err) => {
    console.warn(`[Valkey:${label}] error:`, err.message);
  });

  client.on("ready", () => {
    console.log(`[Valkey:${label}] connected to ${host}`);
  });

  return client;
}

if (primaryHost) {
  writer = createClient(primaryHost, "writer");
  reader = createClient(readerHost, "reader");
} else {
  console.log("[Valkey] VALKEY_PRIMARY_ENDPOINT not set — running with cache disabled");
}

export async function getCachedJson(key) {
  if (!reader) return null;
  try {
    const raw = await reader.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.warn(`[Valkey] GET failed for ${key}:`, err.message);
    return null;
  }
}

export async function setCachedJson(key, value, baseTtlSeconds = 300) {
  if (!writer) return;
  // Add 0–60s jitter to prevent Cache Stampedes when keys expire together
  const ttlWithJitter = baseTtlSeconds + Math.floor(Math.random() * 60);
  try {
    await writer.set(key, JSON.stringify(value), "EX", ttlWithJitter);
  } catch (err) {
    console.warn(`[Valkey] SET failed for ${key}:`, err.message);
  }
}

export async function invalidateCache(key) {
  if (!writer) return;
  try {
    await writer.del(key);
  } catch (err) {
    console.warn(`[Valkey] DEL failed for ${key}:`, err.message);
  }
}

export async function closeCache() {
  await Promise.allSettled([writer?.quit(), reader?.quit()]);
}