import mongoose from "mongoose";
import { DB_NAME } from "../constants.js";
import { User } from "../models/users.model.js";

mongoose.set("bufferCommands", false);

const resolveMongoUri = () => {
  const rawUri = process.env.MONGO_URL || process.env.MONGODB_URI || "";
  if (!rawUri) return "";
  if (rawUri.endsWith("/")) {
    return `${rawUri}${DB_NAME}`;
  }
  return rawUri;
};

const dropLegacyUsernameIndex = async () => {
  try {
    const indexes = await User.collection.indexes();
    const hasLegacyUsernameIndex = indexes.some((idx) => idx?.name === "username_1");
    if (hasLegacyUsernameIndex) {
      await User.collection.dropIndex("username_1");
      console.log("Dropped legacy username_1 index from users collection");
    }
  } catch (error) {
    if (error?.codeName !== "NamespaceNotFound" && error?.codeName !== "IndexNotFound") {
      console.warn("Skipped legacy username_1 index cleanup:", error.message);
    }
  }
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
    await dropLegacyUsernameIndex();
  } catch (error) {
    console.warn("MongoDB not connected — some features may not work:", error.message);
  }
};

export default connectDB;