import mongoose from "mongoose";
import { DB_NAME } from "../constants.js";

mongoose.set("bufferCommands", false);

const connectDB = async () => {
  const mongoUri =
    process.env.MONGODB_URI ||
    (process.env.MONGO_URL ? `${process.env.MONGO_URL}${DB_NAME}` : "");

  if (!mongoUri) {
    console.warn("MongoDB URI not configured — running without database connection");
    return;
  }

  try {
    const connectionINS = await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 3000,
    });
    console.log(`mongo is connected ${connectionINS.connection.host}`);
  } catch (error) {
    console.warn("MongoDB not connected — some features may not work:", error.message);
  }
};

export default connectDB;