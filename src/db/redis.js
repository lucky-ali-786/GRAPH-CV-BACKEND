import { EventEmitter } from "events";
import IORedis from "ioredis";

const memoryStore = new Map();
const memoryExpiry = new Map();
const memoryPubSub = new EventEmitter();
memoryPubSub.setMaxListeners(100);

const isRedisConfigured = () => {
  return Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
};

const getRedisOptions = () => {
  if (process.env.REDIS_URL) {
    return process.env.REDIS_URL;
  }
  return {
    username: process.env.REDIS_USERNAME || "default",
    password: process.env.REDIS_PASSWORD,
    host: process.env.REDIS_HOST,
    port: Number(process.env.REDIS_PORT) || 6379,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  };
};

const pruneExpiredKey = (key) => {
  const expiresAt = memoryExpiry.get(key);
  if (expiresAt && Date.now() >= expiresAt) {
    memoryStore.delete(key);
    memoryExpiry.delete(key);
  }
};

const createMemoryRedisClient = () => {
  const emitter = new EventEmitter();
  const subscriptions = new Map();

  const client = Object.assign(emitter, {
    status: "ready",
    isMock: true,
    async get(key) {
      pruneExpiredKey(key);
      return memoryStore.has(key) ? memoryStore.get(key) : null;
    },
    async set(key, value, mode, duration) {
      memoryStore.set(key, String(value));
      if (mode === "EX" && Number(duration) > 0) {
        memoryExpiry.set(key, Date.now() + Number(duration) * 1000);
      } else if (mode === "PX" && Number(duration) > 0) {
        memoryExpiry.set(key, Date.now() + Number(duration));
      } else {
        memoryExpiry.delete(key);
      }
      return "OK";
    },
    async del(key) {
      memoryExpiry.delete(key);
      return memoryStore.delete(key) ? 1 : 0;
    },
    async incr(key) {
      pruneExpiredKey(key);
      const next = (Number(memoryStore.get(key)) || 0) + 1;
      memoryStore.set(key, String(next));
      return next;
    },
    async expire(key, seconds) {
      if (!memoryStore.has(key)) return 0;
      memoryExpiry.set(key, Date.now() + Number(seconds) * 1000);
      return 1;
    },
    async pexpire(key, ms) {
      if (!memoryStore.has(key)) return 0;
      memoryExpiry.set(key, Date.now() + Number(ms));
      return 1;
    },
    async ttl(key) {
      pruneExpiredKey(key);
      if (!memoryStore.has(key)) return -2;
      const expiresAt = memoryExpiry.get(key);
      if (!expiresAt) return -1;
      return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    },
    async publish(channel, message) {
      const payload = typeof message === "string" ? message : JSON.stringify(message);
      const listeners = memoryPubSub.listenerCount(channel);
      memoryPubSub.emit(channel, payload);
      return listeners;
    },
    async subscribe(channel) {
      if (!subscriptions.has(channel)) {
        const handler = (message) => {
          emitter.emit("message", channel, message);
        };
        subscriptions.set(channel, handler);
        memoryPubSub.on(channel, handler);
      }
      return subscriptions.size;
    },
    async unsubscribe(channel) {
      const handler = subscriptions.get(channel);
      if (handler) {
        memoryPubSub.removeListener(channel, handler);
        subscriptions.delete(channel);
      }
      return subscriptions.size;
    },
    duplicate() {
      return createMemoryRedisClient();
    },
    async quit() {
      for (const [channel, handler] of subscriptions.entries()) {
        memoryPubSub.removeListener(channel, handler);
      }
      subscriptions.clear();
      return "OK";
    },
    disconnect() {
      for (const [channel, handler] of subscriptions.entries()) {
        memoryPubSub.removeListener(channel, handler);
      }
      subscriptions.clear();
    },
  });

  queueMicrotask(() => {
    emitter.emit("connect");
  });

  return client;
};

const createRedisClient = () => {
  if (!isRedisConfigured()) {
    return createMemoryRedisClient();
  }
  const options = getRedisOptions();
  if (typeof options === "string") {
    return new IORedis(options, { maxRetriesPerRequest: null });
  }
  return new IORedis(options);
};

export const connection = createRedisClient();
export const redis = connection;
export { isRedisConfigured, getRedisOptions, createRedisClient };