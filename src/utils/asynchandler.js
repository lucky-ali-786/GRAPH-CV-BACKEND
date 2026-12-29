const isJwtAuthError = (error) =>
  error?.name === "TokenExpiredError" ||
  error?.name === "JsonWebTokenError" ||
  error?.name === "NotBeforeError" ||
  String(error?.message || "").toLowerCase().includes("jwt expired");

export const asynchandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((error) => {
      if (isJwtAuthError(error)) {
        return res.status(401).json({
          success: false,
          code: "TOKEN_EXPIRED",
          message: "Session expired. Please sign in again.",
        });
      }

      const status =
        error?.Statuscode && error.Statuscode >= 100 && error.Statuscode <= 599
          ? error.Statuscode
          : 500;

      const payload = {
        success: false,
        message: error?.message || "Internal server error",
      };
      if (error?.code) {
        payload.code = error.code;
      }

      return res.status(status).json(payload);
    });
  };
};
