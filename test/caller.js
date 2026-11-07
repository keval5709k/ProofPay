/**
 * ProofPay — Test Request Helper
 * Dispatches HTTP requests directly to an Express app via node:http IncomingMessage & ServerResponse,
 * perfectly compatible with sandboxed environments, JSON body parsing, and stream piping (express.static).
 */

import http from "node:http";
import { Readable } from "node:stream";

export function createCaller(app) {
  return async function callApi(method, pathAndQuery, { headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
      const socket = new Readable({ read() {} });
      const req = new http.IncomingMessage(socket);
      req.method = method.toUpperCase();
      req.url = pathAndQuery;
      req.headers = {
        host: "localhost:3000",
        ...Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
        )
      };

      let bodyBuffer = null;
      if (body !== null && body !== undefined) {
        const bodyStr = typeof body === "string" ? body : JSON.stringify(body);
        bodyBuffer = Buffer.from(bodyStr);
        if (!req.headers["content-type"]) {
          req.headers["content-type"] = "application/json";
        }
        req.headers["content-length"] = String(bodyBuffer.length);
      }

      const res = new http.ServerResponse(req);
      const chunks = [];

      res.write = (chunk, enc, cb) => {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
        }
        if (typeof cb === "function") cb();
        return true;
      };

      res.end = (chunk, enc, cb) => {
        if (typeof chunk === "function") {
          cb = chunk;
          chunk = null;
        }
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
        }
        if (typeof cb === "function") cb();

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
          headers: res.getHeaders ? res.getHeaders() : {},
          text: async () => rawBody,
          json: async () => (json !== null ? json : JSON.parse(rawBody)),
          body: rawBody
        });
      };

      app.handle(req, res, (err) => {
        if (err) reject(err);
      });

      if (bodyBuffer) {
        req.push(bodyBuffer);
      }
      req.push(null);
    });
  };
}
