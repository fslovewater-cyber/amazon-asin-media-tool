import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT ?? 3000);
const ROOT = resolve(".");
const PUBLIC_DIR = join(ROOT, "public");
const DOWNLOADS_DIR = join(ROOT, "downloads");
const activeJobs = new Map();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ts": "video/mp2t",
  ".m3u8": "application/vnd.apple.mpegurl"
};

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function sendText(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function safeResolve(baseDir, requestPath) {
  const decoded = decodeURIComponent(requestPath);
  const normalized = normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  const target = resolve(baseDir, normalized);
  return target.startsWith(baseDir) ? target : null;
}

async function serveFile(response, filePath) {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) {
      sendText(response, 404, "Not found");
      return;
    }

    response.writeHead(200, {
      "content-type": MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream"
    });
    createReadStream(filePath).pipe(response);
  } catch {
    sendText(response, 404, "Not found");
  }
}

function normalizeSite(site) {
  return String(site ?? "").trim().toLowerCase();
}

function normalizeAsin(asin) {
  return String(asin ?? "").trim().toUpperCase();
}

function jobKey(asin, site) {
  return `${site}:${asin}`;
}

async function startScrape(request, response) {
  let body;
  try {
    body = await readJson(request);
  } catch {
    sendJson(response, 400, { error: "Invalid JSON body." });
    return;
  }

  const asin = normalizeAsin(body.asin);
  const site = normalizeSite(body.site);
  const videoQuality = String(body.videoQuality ?? "720").trim();

  if (!/^[A-Z0-9]{10}$/.test(asin)) {
    sendJson(response, 400, { error: "ASIN must be 10 letters/numbers." });
    return;
  }

  if (!site) {
    sendJson(response, 400, { error: "Site is required." });
    return;
  }

  const key = jobKey(asin, site);
  const existing = activeJobs.get(key);
  if (existing && existing.status === "running") {
    sendJson(response, 409, { error: "This ASIN/site is already running.", jobId: key });
    return;
  }

  const args = [
    "src/amazon-image-scraper.js",
    asin,
    site,
    "--video-quality",
    videoQuality
  ];

  const job = {
    id: key,
    asin,
    site,
    videoQuality,
    status: "running",
    logs: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null
  };
  activeJobs.set(key, job);

  const child = spawn(process.execPath, args, { cwd: ROOT, shell: false });
  child.stdout.on("data", (chunk) => job.logs.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => job.logs.push(chunk.toString("utf8")));
  child.on("close", (code) => {
    job.status = code === 0 ? "completed" : "failed";
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
  });

  sendJson(response, 202, { jobId: key });
}

async function getJob(requestUrl, response) {
  const asin = normalizeAsin(requestUrl.searchParams.get("asin"));
  const site = normalizeSite(requestUrl.searchParams.get("site"));
  const job = activeJobs.get(jobKey(asin, site));
  sendJson(response, 200, job ?? { status: "idle", logs: [] });
}

async function getResult(requestUrl, response) {
  const asin = normalizeAsin(requestUrl.searchParams.get("asin"));
  const site = normalizeSite(requestUrl.searchParams.get("site"));
  const metadataPath = join(DOWNLOADS_DIR, site.replace(/[^a-z0-9.-]/gi, "_"), asin, "metadata.json");

  try {
    const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    sendJson(response, 200, metadata);
  } catch {
    sendJson(response, 404, { error: "No metadata found for this ASIN/site." });
  }
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);

  if (request.method === "POST" && requestUrl.pathname === "/api/scrape") {
    await startScrape(request, response);
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/job") {
    await getJob(requestUrl, response);
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/api/result") {
    await getResult(requestUrl, response);
    return;
  }

  if (request.method === "GET" && requestUrl.pathname.startsWith("/downloads/")) {
    const filePath = safeResolve(DOWNLOADS_DIR, requestUrl.pathname.replace(/^\/downloads\//, ""));
    await serveFile(response, filePath ?? "");
    return;
  }

  if (request.method === "GET") {
    const relativePath = requestUrl.pathname === "/" ? "index.html" : requestUrl.pathname.slice(1);
    const filePath = safeResolve(PUBLIC_DIR, relativePath);
    await serveFile(response, filePath ?? "");
    return;
  }

  sendText(response, 405, "Method not allowed");
}

createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    sendJson(response, 500, { error: error.message });
  });
}).listen(PORT, () => {
  console.log(`Amazon ASIN media tool running at http://localhost:${PORT}`);
});
