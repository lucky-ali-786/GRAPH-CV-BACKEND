import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const configureCloudinary = () => {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "drqnl2neh",
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
};

const safeUnlink = (filePath) => {
  if (!filePath || typeof filePath !== "string") return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    return;
  }
};

const uploadFileOnCloudinary = async (localFilePath) => {
  try {
    if (!localFilePath) return null;
    configureCloudinary();
    const response = await cloudinary.uploader.upload(localFilePath, {
      resource_type: "image",
    });
    if (!response?.secure_url) return null;
    return {
      secure_url: response.secure_url,
      public_id: response.public_id || "",
    };
  } catch {
    return null;
  } finally {
    safeUnlink(localFilePath);
  }
};

const deleteFromCloudinary = async (publicId) => {
  if (!publicId || typeof publicId !== "string") return false;
  try {
    configureCloudinary();
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: "image",
    });
    return result?.result === "ok" || result?.result === "not found";
  } catch {
    return false;
  }
};

export {
  uploadFileOnCloudinary,
  deleteFromCloudinary,
  safeUnlink,
};
