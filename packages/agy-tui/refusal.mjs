// Shared failure object for the Messages route.
// Every module reports a failure as a Refusal; only messages-out.mjs turns it into a Response.
export const SHAPE_HEADER = "X-Magpie-Shape-Refused"

export const KIND_BY_STATUS = {
  400: "invalid_request_error",
  401: "authentication_error",
  403: "permission_error",
  404: "not_found_error",
  405: "invalid_request_error",
  413: "request_too_large",
  429: "rate_limit_error",
  499: "api_error",
  500: "api_error",
  501: "api_error",
  502: "api_error",
  503: "overloaded_error",
  504: "api_error",
}

export class Refusal extends Error {
  constructor(status, message, { kind, headers = {}, shape = false } = {}) {
    super(message)
    this.name = "Refusal"
    this.status = status
    this.kind = kind ?? KIND_BY_STATUS[status] ?? "api_error"
    this.headers = shape ? { ...headers, [SHAPE_HEADER]: "1" } : { ...headers }
  }
}

// A valid request this plugin does not support: 400 + X-Magpie-Shape-Refused: 1 so magpie tries the next candidate.
export const shapeRefusal = (message) => new Refusal(400, message, { shape: true })
// A malformed request.
export const badRequest = (message) => new Refusal(400, message)

export const isShape = (refusal) => refusal?.headers?.[SHAPE_HEADER] === "1"
