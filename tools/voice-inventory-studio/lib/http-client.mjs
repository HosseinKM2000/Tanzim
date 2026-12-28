import http from "node:http";
import https from "node:https";

/**
 * Sends an HTTP/HTTPS request forcing IPv4 (`family: 4`) to avoid Windows undici/IPv6
 * connect timeouts against Iranian/custom TLS endpoints, while preserving `fetchImpl`
 * injection for unit tests.
 */
export async function httpRequest(url, { method = "GET", headers = {}, body = null, timeoutMs = 60000, fetchImpl = null } = {}) {
  if (fetchImpl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
      const text = await resp.text();
      return { ok: resp.ok, status: resp.status, text };
    } finally {
      clearTimeout(timer);
    }
  }

  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const transport = parsedUrl.protocol === "http:" ? http : https;
    const payload =
      body == null
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), "utf8");

    const reqHeaders = { ...headers };
    if (payload && !reqHeaders["Content-Length"] && !reqHeaders["content-length"]) {
      reqHeaders["Content-Length"] = String(payload.length);
    }

    const req = transport.request(
      parsedUrl,
      {
        method,
        headers: reqHeaders,
        family: 4,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = res.statusCode || 0;
          resolve({ ok: status >= 200 && status < 300, status, text });
        });
      },
    );

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error(`مهلت اتصال به سرور به پایان رسید (${Math.round(timeoutMs / 1000)} ثانیه)`));
    });

    if (payload) req.write(payload);
    req.end();
  });
}
