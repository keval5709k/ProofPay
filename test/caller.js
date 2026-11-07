/**
 * ProofPay — Test Request Helper
 * Dispatches HTTP requests directly to an Express app via node:stream Readable,
 * perfectly compatible with sandboxed environments without opening TCP sockets.
 */

import { Readable } from "node:stream";
import { EventEmitter } from "node:events";

export function createCaller(app) {
  return async function callApi(method, pathAndQuery, { headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
      const [pathname, search] = pathAndQuery.split("?");

      let bodyBuffer = null;
      if (body !== null && body !== undefined) {
        const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
        bodyBuffer = Buffer.from(bodyStr);
      }

      const req = Readable.from(bodyBuffer ? [bodyBuffer] : []);
      req.method = method.toUpperCase();
      req.url = pathAndQuery;
      req.originalUrl = pathAndQuery;
      req.path = pathname;
      req.query = {};
      if (search) {
        const sp = new URLSearchParams(search);
        for (const [k, v] of sp.entries()) {
          req.query[k] = v;
        }
      }

      req.headers = {
        host: "localhost:3000",
        ...Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
        )
      };

      if (bodyBuffer) {
        if (!req.headers["content-type"]) {
          req.headers["content-type"] = "application/json";
        }
        req.headers["content-length"] = String(bodyBuffer.length);
      }

      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      res.headersSent = false;

      res.setHeader = (key, val) => {
        res.headers[key.toLowerCase()] = val;
      };
      res.getHeader = (key) => res.headers[key.toLowerCase()];
      res.removeHeader = (key) => delete res.headers[key.toLowerCase()];

      const chunks = [];
      res.write = (chunk) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return true;
      };

      res.writeHead = (status, maybeHeaders) => {
        res.statusCode = status;
        if (maybeHeaders) {
          for (const [k, v] of Object.entries(maybeHeaders)) {
            res.setHeader(k, v);
          }
        }
        return res;
      };

      res.end = (chunk) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        res.headersSent = true;
        const rawBody = Buffer.concat(chunks).toString("utf8");

        let json = null;
        try {
          json = JSON.parse(rawBody);
        } catch {
          // not json
        }

        resolve({
          status: res.statusCode,
          statusCode: res.statusCode,
          headers: res.headers,
          text: async () => rawBody,
          json: async () => (json !== null ? json : JSON.parse(rawBody)),
          body: rawBody
        });
      };

      app.handle(req, res, (err) => {
        if (err) reject(err);
      });
    });
  };
}
