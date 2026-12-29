class ApiError extends Error {
  constructor(
    Statuscode,
    message = "something went wrong",
    errors = [],
    stack = "",
    code = null
  ) {
    super(message);
    this.Statuscode = Statuscode;
    this.data = null;
    this.message = message;
    this.success = false;
    this.errors = errors;
    if (code) {
      this.code = code;
    }
    if (stack) {
      this.stack = stack;
    }
  }
}

export { ApiError };
