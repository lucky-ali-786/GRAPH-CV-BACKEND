import { connection } from "../db/redis.js";

const DEFAULT_WINDOW_SECONDS = 15 * 60;
const DEFAULT_MAX_REQUESTS = 30;

export const createAiJobRateLimiter = ({
  windowSeconds = DEFAULT_WINDOW_SECONDS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  keyPrefix = "graphcv:rl",
} = {}) => {
  return async (req, res, next) => {
    try {
      const userKey = req.user?._id ? req.user._id.toString() : req.ip;
      const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
      const key = `${keyPrefix}:${userKey}:${bucket}`;

      const count = await connection.incr(key);
      if (count === 1) {
        await connection.expire(key, windowSeconds);
      }

      const remaining = Math.max(0, maxRequests - count);
      res.setHeader("X-RateLimit-Limit", String(maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(remaining));

      if (count > maxRequests) {
        const ttl = await connection.ttl(key);
        const retryAfter = ttl > 0 ? ttl : windowSeconds;
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({
          success: false,
          message: `Rate limit exceeded. Max ${maxRequests} requests per ${Math.round(windowSeconds / 60)} minutes.`,
          retryAfterSeconds: retryAfter,
        });
      }

      return next();
    } catch {
      return next();
    }
  };
};

export const aiJobRateLimiter = createAiJobRateLimiter();
