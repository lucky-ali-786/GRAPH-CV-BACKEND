import jwt from "jsonwebtoken";
import { User } from "../models/users.model.js";

const buildCookieOptions = () => {
  const isProd = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? "none" : "lax",
  };
};

const clearAuthCookies = (res) => {
  const cookieOptions = buildCookieOptions();
  res.clearCookie("accessToken", cookieOptions);
  res.clearCookie("refreshToken", cookieOptions);
};

const sendTokenExpiredResponse = (res) => {
  clearAuthCookies(res);
  return res.status(401).json({
    success: false,
    code: "TOKEN_EXPIRED",
    message: "Session expired. Please sign in again.",
  });
};

const VerifyJwt = async (req, res, next) => {
  const authHeader = req.header("Authorization");
  const bearerToken =
    authHeader && /^Bearer\s+/i.test(authHeader)
      ? authHeader.replace(/^Bearer\s+/i, "").trim()
      : null;
  const token = req.cookies?.accessToken || bearerToken;

  if (!token) {
    clearAuthCookies(res);
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "Authentication required. Please sign in.",
    });
  }

  let decodedToken;
  try {
    decodedToken = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
  } catch (error) {
    if (
      error?.name === "TokenExpiredError" ||
      error?.name === "JsonWebTokenError" ||
      error?.name === "NotBeforeError" ||
      String(error?.message || "").toLowerCase().includes("jwt expired")
    ) {
      return sendTokenExpiredResponse(res);
    }
    return sendTokenExpiredResponse(res);
  }

  try {
    const user = await User.findById(decodedToken?._id).select("-password -refreshToken");
    if (!user) {
      return sendTokenExpiredResponse(res);
    }
    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
};

export {
  VerifyJwt,
  buildCookieOptions,
  clearAuthCookies,
  sendTokenExpiredResponse,
};
