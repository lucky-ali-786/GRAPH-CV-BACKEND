import IORedis from "ioredis";

const rawUri = process.env.VALKEY_URI?.trim() || "";
const normalizedUri = rawUri
  ? rawUri.replace(/^valkeys:\/\//i, "rediss://")
  : "";

const isValkeyConfigured = () => Boolean(normalizedUri);

const createValkeyClient = () => {
  if (!normalizedUri) return null;

  const client = new IORedis(normalizedUri, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 400, 1500)),
  });

  client.on("ready", () => {
    console.log("Valkey connection ready");
  });

  client.on("error", (err) => {
    console.error("Valkey connection error:", err?.message || "unknown error");
  });

  return client;
};

const valkey = createValkeyClient();

const isValkeyReady = () => Boolean(valkey && valkey.status === "ready");

export { valkey, isValkeyConfigured, isValkeyReady };
