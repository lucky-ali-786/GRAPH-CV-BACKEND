import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const uploadFileOnCloudinary = async (localPathFile) => {
  try {
    if (!localPathFile) return null;
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "drqnl2neh",
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    const response = await cloudinary.uploader.upload(localPathFile, {
      resource_type: "auto",
    });
    return response;
  } catch {
    return null;
  } finally {
    if (localPathFile && fs.existsSync(localPathFile)) {
      try {
        fs.unlinkSync(localPathFile);
      } catch {
        return null;
      }
    }
  }
};

export { uploadFileOnCloudinary };
