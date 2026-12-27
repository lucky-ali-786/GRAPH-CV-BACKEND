import 'dotenv/config';
import { app, server } from './app.js';
import connectDB from './db/db.js';
import { connection } from "./db/redis.js";

const PORT = Number(process.env.PORT) || 3000;

connection.on("connect", () => {
  console.log("✅ Redis stub ready (in-memory)");
});
connection.on("error", (err) => {
  console.error("❌ Redis error:", err);
});

connectDB().finally(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
});

export { app };
