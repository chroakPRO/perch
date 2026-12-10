#!/usr/bin/env node

// Capture one authenticated ChatGPT request through Chrome DevTools Protocol.
// The result contains credentials and must only be consumed over a private pipe.

const http = require("http");

const cdpBase = process.env.CHATGPT_WEB_CDP_URL || "http://127.0.0.1:9222";
const timeoutMs = Number(process.env.CHATGPT_WEB_AUTH_TIMEOUT_MS || "15000");

function fail(message) {
  process.stderr.write(`chatgpt-web auth: ${message}\n`);
  process.exit(1);
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(new Error("Chrome returned invalid debugger metadata"));
        }
      });
    }).on("error", reject);
  });
}

async function main() {
  const pages = await getJson(`${cdpBase}/json/list`);
  const page = pages.find((item) =>
    item.type === "page" && new URL(item.url).origin === "https://chatgpt.com");
  if (!page) {
    fail("no ChatGPT tab found in the debugging browser");
  }

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const requests = new Map();
  const extraHeaders = new Map();
  let sequence = 0;
  let finished = false;

  const timer = setTimeout(() => {
    if (!finished) {
      socket.close();
      fail("timed out waiting for an authenticated conversation request");
    }
  }, timeoutMs);

  function send(method, params = {}) {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params }));
    return id;
  }

  // A minimized window never loads the sidebar's conversation list, so after a
  // grace period any authenticated GET of /backend-api/me carries the same
  // credentials. The list URL is then the standard first page.
  const FALLBACK_LIST_URL = "https://chatgpt.com/backend-api/conversations?offset=0&limit=28&order=updated";
  let fallbackId = null;
  const fallbackIds = new Set();
  let fallbackReady = false;

  function finish(requestId, allowMissingExtraHeaders = false, url = null) {
    if (finished || !requests.has(requestId) ||
        (!allowMissingExtraHeaders && !extraHeaders.has(requestId))) {
      return;
    }
    const request = requests.get(requestId);
    const headers = { ...request.headers, ...extraHeaders.get(requestId) };
    if (!Object.entries(headers).some(([key, value]) =>
      key.toLowerCase() === "authorization" && typeof value === "string" &&
      /^Bearer\s+\S+/i.test(value))) return;
    finished = true;
    clearTimeout(timer);
    const result = {
      url: url || request.url,
      method: request.method,
      headers,
    };
    process.stdout.write(JSON.stringify(result), () => process.exit(0));
  }

  let networkEnableId;
  socket.addEventListener("open", () => {
    networkEnableId = send("Network.enable");
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id === networkEnableId && networkEnableId !== undefined) {
      if (message.error) fail("could not enable Chrome network events");
      send("Page.reload");
      setTimeout(() => {
        fallbackReady = true;
        if (fallbackId) finish(fallbackId, true, FALLBACK_LIST_URL);
      }, Number(process.env.CHATGPT_WEB_AUTH_FALLBACK_MS || "5000"));
    } else if (message.method === "Network.requestWillBeSent") {
      const { requestId, request } = message.params;
      if (isTarget(request)) {
        requests.set(requestId, request);
        finish(requestId);
        if (!finished) setTimeout(() => finish(requestId, true), 350);
      } else if (isFallback(request)) {
        requests.set(requestId, request);
        fallbackIds.add(requestId);
        setTimeout(() => {
          fallbackId = fallbackId || requestId;
          if (fallbackReady) finish(fallbackId, true, FALLBACK_LIST_URL);
        }, 350);
      }
    } else if (message.method === "Network.requestWillBeSentExtraInfo") {
      const { requestId, headers } = message.params;
      extraHeaders.set(requestId, headers);
      if (!fallbackIds.has(requestId)) finish(requestId);
    }
  });
  socket.addEventListener("error", () => {
    if (!finished) fail("lost the Chrome debugger connection");
  });
}

function isTarget(request) {
  try {
    const url = new URL(request.url);
    return request.method === "GET" && url.origin === "https://chatgpt.com" &&
      url.pathname === "/backend-api/conversations";
  } catch (_error) {
    return false;
  }
}

function isFallback(request) {
  try {
    const url = new URL(request.url);
    return request.method === "GET" && url.origin === "https://chatgpt.com" &&
      url.pathname === "/backend-api/me";
  } catch (_error) {
    return false;
  }
}

module.exports = { isTarget, isFallback };
if (require.main === module) main().catch((error) => fail(error.message));
