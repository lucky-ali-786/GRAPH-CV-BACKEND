import mongoose from "mongoose";
import { DB_NAME } from "../constants.js";

mongoose.set("bufferCommands", false);

const resolveMongoUri = () => {
  const rawUri = process.env.MONGO_URL || process.env.MONGODB_URI || "";
  if (!rawUri) return "";
  if (rawUri.endsWith("/")) {
    return `${rawUri}${DB_NAME}`;
  }
  return rawUri;
};

const connectDB = async () => {
  const mongoUri = resolveMongoUri();
  if (!mongoUri) {
    console.warn("MongoDB URI not configured — running without database connection");
    return;
  }

  try {
    const connectionINS = await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`mongo is connected ${connectionINS.connection.host}`);
  } catch (error) {
    console.warn("MongoDB not connected — some features may not work:", error.message);
  }
};

export default connectDB;