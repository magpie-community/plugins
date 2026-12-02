export function resolveServiceBase(service, href, port) {
  if (service) {
    try {
      const url = new URL(service, href)
      if (url.protocol === "http:" || url.protocol === "https:") {
        if (!url.pathname.endsWith("/")) url.pathname += "/"
        return url
      }
    } catch {}
  }
  return new URL(`http://127.0.0.1:${port}/`)
}
