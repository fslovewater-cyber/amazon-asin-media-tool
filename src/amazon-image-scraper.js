import { mkdir, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

const SITE_DOMAINS = {
  us: "www.amazon.com",
  uk: "www.amazon.co.uk",
  de: "www.amazon.de",
  fr: "www.amazon.fr",
  it: "www.amazon.it",
  es: "www.amazon.es",
  ca: "www.amazon.ca",
  mx: "www.amazon.com.mx",
  jp: "www.amazon.co.jp",
  au: "www.amazon.com.au",
  nl: "www.amazon.nl",
  se: "www.amazon.se",
  pl: "www.amazon.pl",
  sg: "www.amazon.sg"
};

const FETCH_TIMEOUT_MS = 30000;

function parseArgs(argv) {
  const args = { out: "downloads", download: true, videoQuality: "720" };
  const positional = [];

  if (argv.includes("--help") || argv.includes("-h")) {
    args.help = true;
    return args;
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--no-download") {
      args.download = false;
      continue;
    }

    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = value;
    index += 1;
  }

  args.asin ??= process.env.npm_config_asin ?? positional[0];
  args.site ??= process.env.npm_config_site ?? positional[1];
  args.videoQuality = args["video-quality"] ?? process.env.npm_config_video_quality ?? args.videoQuality ?? "720";

  if (!args.asin) throw new Error("Missing required argument: --asin");
  if (!args.site) throw new Error("Missing required argument: --site");

  args.asin = args.asin.trim().toUpperCase();
  args.site = args.site.trim().toLowerCase();
  args.videoQuality = String(args.videoQuality).trim().toLowerCase();

  if (!/^[A-Z0-9]{10}$/.test(args.asin)) {
    throw new Error("ASIN should be 10 letters/numbers, for example B0EXAMPLE1.");
  }

  return args;
}

function printHelp() {
  console.log(`
Usage:
  npm run scrape -- --asin B0EXAMPLE1 --site us
  npm run scrape -- B0EXAMPLE1 us

Options:
  --asin <ASIN>       Required. 10-character Amazon ASIN.
  --site <site>       Required. Site code such as us, uk, de, jp, or domain such as amazon.com.
  --out <directory>   Output directory. Default: downloads
  --video-quality     Video short-side quality: 480, 720, 1080, highest. Default: 720
  --no-download       Only write metadata.json, do not download image files.
  --help              Show this help.
`);
}

function domainForSite(site) {
  const cleaned = site.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  return SITE_DOMAINS[cleaned] ?? (cleaned.startsWith("amazon.") ? `www.${cleaned}` : cleaned);
}

function productUrl(asin, site) {
  const domain = domainForSite(site);
  return `https://${domain}/dp/${asin}?th=1&psc=1`;
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function cleanUrl(rawUrl) {
  if (!rawUrl) return null;

  let url = decodeHtmlEntities(rawUrl)
    .replace(/\\\//g, "/")
    .replace(/\\u002F/g, "/")
    .replace(/^\/\//, "https://")
    .trim();

  const queryIndex = url.indexOf("?");
  if (queryIndex !== -1) url = url.slice(0, queryIndex);

  if (!/^https:\/\/.*media-amazon\.com\/images\//i.test(url)) return null;
  return url;
}

function originalAmazonImageUrl(url) {
  return url.replace(/\._[^./]+_\.(jpg|jpeg|png|webp|gif)$/i, ".$1");
}

function imageIdentity(url) {
  const originalUrl = originalAmazonImageUrl(url);
  return originalUrl.toLowerCase();
}

function addImage(images, seen, kind, url, source, metadata = {}) {
  const cleaned = cleanUrl(url);
  if (!cleaned) return;

  const finalUrl = kind === "gallery" ? originalAmazonImageUrl(cleaned) : cleaned;
  const key = kind === "gallery" ? `${kind}:${imageIdentity(finalUrl)}` : `${kind}:${finalUrl}`;
  if (seen.has(key)) return;

  seen.add(key);
  images.push({
    kind,
    url: finalUrl,
    source,
    ...metadata,
    originalSourceUrl: cleaned === finalUrl ? undefined : cleaned
  });
}

function parseDynamicImageAttributes(html, images, seen) {
  const pattern = /data-a-dynamic-image=(["'])(.*?)\1/gis;
  for (const match of html.matchAll(pattern)) {
    const jsonText = decodeHtmlEntities(match[2]);
    const urlPattern = /"(https?:\\?\/\\?\/[^"]+?)"\s*:/g;
    for (const urlMatch of jsonText.matchAll(urlPattern)) {
      addImage(images, seen, "gallery", urlMatch[1], "data-a-dynamic-image");
    }
  }
}

function extractBracketed(text, startIndex, openChar, closeChar) {
  let depth = 0;
  let quote = null;
  let escaped = false;

  for (let index = startIndex; index < text.length; index += 1) {
    const char = text[index];

    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }

    if (char === openChar) depth += 1;
    if (char === closeChar) depth -= 1;

    if (depth === 0) {
      return text.slice(startIndex, index + 1);
    }
  }

  return "";
}

function parseColorImages(html, images, seen) {
  const markerPattern = /['"]colorImages['"]\s*:/g;

  for (const markerMatch of html.matchAll(markerPattern)) {
    const initialMatch = /['"]initial['"]\s*:\s*\[/.exec(html.slice(markerMatch.index));
    if (!initialMatch) continue;

    const arrayStart = markerMatch.index + initialMatch.index + initialMatch[0].lastIndexOf("[");
    const block = extractBracketed(html, arrayStart, "[", "]");
    if (!block) continue;

    for (const item of splitTopLevelObjects(block)) {
      const variant = matchField(item, "variant");
      const hiRes = matchField(item, "hiRes");
      const large = matchField(item, "large");
      const main = bestMainImageUrl(item);
      const thumb = matchField(item, "thumb");
      const selected = hiRes ?? main ?? large ?? thumb;

      if (selected) {
        addImage(images, seen, "gallery", selected, hiRes ? "colorImages.hiRes" : "colorImages.fallback", { variant });
      }
    }
  }
}

function splitTopLevelObjects(arrayBlock) {
  const objects = [];

  for (let index = 0; index < arrayBlock.length; index += 1) {
    if (arrayBlock[index] !== "{") continue;

    const object = extractBracketed(arrayBlock, index, "{", "}");
    if (object) {
      objects.push(object);
      index += object.length - 1;
    }
  }

  return objects;
}

function matchField(text, field) {
  const match = new RegExp(`"${field}"\\s*:\\s*(?:"([^"]+)"|null)`).exec(text);
  return match?.[1] ?? null;
}

function bestMainImageUrl(item) {
  const mainMatch = /"main"\s*:\s*\{([\s\S]*?)\}\s*,\s*"variant"/.exec(item);
  if (!mainMatch) return null;

  const candidates = [...mainMatch[1].matchAll(/"(https?:\\?\/\\?\/[^"]+)"\s*:\s*\[(\d+),\s*(\d+)\]/g)]
    .map((match) => ({
      url: match[1],
      pixels: Number(match[2]) * Number(match[3])
    }))
    .sort((left, right) => right.pixels - left.pixels);

  return candidates[0]?.url ?? null;
}

function parseLandingImages(html, images, seen) {
  const patterns = [
    /"landingImage"\s*:\s*"([^"]+)"/g,
    /"imageGalleryData"\s*:\s*\[[\s\S]{0,50000}?\]/g
  ];

  for (const urlMatch of html.matchAll(patterns[0])) {
    addImage(images, seen, "gallery", urlMatch[1], "landingImage");
  }

  for (const blockMatch of html.matchAll(patterns[1])) {
    for (const urlMatch of blockMatch[0].matchAll(/"(?:mainUrl|large|hiRes)"\s*:\s*"([^"]+)"/g)) {
      addImage(images, seen, "gallery", urlMatch[1], "imageGalleryData");
    }
  }
}

function parseVideoPosterImages(html, images, seen) {
  for (const video of extractVideos(html)) {
    const poster = video.videoImageUrlUnchanged ?? video.hiResVideoImageUrl ?? video.videoImageUrl;
    addImage(images, seen, "gallery", poster, "videoItems.poster", {
      mediaType: "videoPoster",
      videoTitle: video.title,
      videoDuration: video.formattedDuration
    });
  }
}

function extractVideos(html) {
  const decodedHtml = decodeHtmlEntities(html);
  const videos = [];
  let searchIndex = 0;

  while (searchIndex < decodedHtml.length) {
    const markerIndex = decodedHtml.indexOf('data-video-items="[', searchIndex);
    if (markerIndex === -1) break;

    const arrayStart = decodedHtml.indexOf("[", markerIndex);
    const json = extractBracketed(decodedHtml, arrayStart, "[", "]");
    searchIndex = arrayStart + Math.max(json.length, 1);

    if (!json) continue;

    try {
      for (const item of JSON.parse(json)) {
        if (!item.videoURL || videos.some((video) => video.url === item.videoURL)) continue;
        videos.push({
          id: item.asin,
          title: item.title,
          duration: item.formattedDuration,
          url: item.videoURL,
          posterUrl: item.videoImageUrlUnchanged ?? item.hiResVideoImageUrl ?? item.videoImageUrl,
          raw: item
        });
      }
    } catch {
      // Amazon occasionally changes this blob; ignore malformed blocks and keep image scraping working.
    }
  }

  return videos;
}

function extractAplusHtml(html) {
  const sections = [];
  const markers = [
    'id="aplus"',
    "id='aplus'",
    'cel_widget_id="aplus"',
    "aplus-v2",
    "aplus-module"
  ];

  for (const marker of markers) {
    const index = html.indexOf(marker);
    if (index !== -1) {
      sections.push(html.slice(Math.max(0, index - 5000), index + 180000));
    }
  }

  return sections.length ? sections.join("\n") : "";
}

function parseAplusImages(html, images, seen) {
  const aplusHtml = extractAplusHtml(html);
  if (!aplusHtml) return;

  const imgPattern = /<img\b[^>]*?(?:src|data-src|data-a-hires)=["']([^"']+)["'][^>]*>/gis;
  for (const match of aplusHtml.matchAll(imgPattern)) {
    addImage(images, seen, "aplus", match[1], "aplus img tag");
  }

  const backgroundPattern = /background(?:-image)?\s*:\s*url\((["']?)(.*?)\1\)/gis;
  for (const match of aplusHtml.matchAll(backgroundPattern)) {
    addImage(images, seen, "aplus", match[2], "aplus background");
  }
}

function extractImages(html) {
  const images = [];
  const seen = new Set();

  parseColorImages(html, images, seen);
  parseDynamicImageAttributes(html, images, seen);
  parseLandingImages(html, images, seen);
  parseVideoPosterImages(html, images, seen);
  parseAplusImages(html, images, seen);

  return images;
}

function extractPageAssets(html) {
  return {
    images: extractImages(html),
    videos: extractVideos(html)
  };
}

function imageExtension(url, contentType = "") {
  const contentExt = contentType.includes("png")
    ? ".png"
    : contentType.includes("webp")
      ? ".webp"
      : contentType.includes("gif")
        ? ".gif"
        : contentType.includes("jpeg") || contentType.includes("jpg")
          ? ".jpg"
          : "";

  if (contentExt) return contentExt;

  const pathExt = extname(new URL(url).pathname).toLowerCase();
  return [".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(pathExt) ? pathExt : ".jpg";
}

function safeFilename(value, fallback) {
  const cleaned = (value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

  return cleaned || fallback;
}

async function fileExists(filePath) {
  try {
    const result = await stat(filePath);
    return result.isFile() && result.size > 0;
  } catch {
    return false;
  }
}

async function fetchText(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7",
      "cache-control": "no-cache",
      "pragma": "no-cache",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    }
  });

  const text = await response.text();
  return { status: response.status, text };
}

async function downloadImage(image, filePath) {
  const urlCandidates = [
    image.url,
    image.originalSourceUrl
  ].filter(Boolean);

  let lastError = null;

  for (const url of urlCandidates) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      await writeFile(filePath, buffer);
      image.downloadedUrl = url;
      return imageExtension(url, response.headers.get("content-type") ?? "");
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("No downloadable URL");
}

async function fetchBuffer(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

async function fetchPlaylist(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "accept": "application/vnd.apple.mpegurl,application/x-mpegURL,*/*",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return response.text();
}

function parseHighestBandwidthPlaylist(masterText, masterUrl, videoQuality) {
  const lines = masterText.split(/\r?\n/);
  const streams = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;

    const bandwidth = Number(/BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
    const resolution = /RESOLUTION=([^,]+)/.exec(line)?.[1] ?? "";
    const [width, height] = resolution.split("x").map((value) => Number(value));
    const shortSide = Math.min(width || 0, height || 0);
    const nextLine = lines.slice(index + 1).find((candidate) => candidate.trim() && !candidate.trim().startsWith("#"));
    if (!nextLine) continue;

    const url = new URL(nextLine.trim(), masterUrl).toString();
    streams.push({ url, bandwidth, resolution, shortSide });
  }

  if (!streams.length) return null;
  if (videoQuality === "highest") {
    return streams.sort((left, right) => right.bandwidth - left.bandwidth)[0];
  }

  const maxShortSide = Number(videoQuality) || 720;
  const eligible = streams.filter((stream) => stream.shortSide && stream.shortSide <= maxShortSide);
  return (eligible.length ? eligible : streams).sort((left, right) => right.bandwidth - left.bandwidth)[0];
}

function parsePlaylistMediaUrls(playlistText, playlistUrl) {
  return playlistText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => new URL(line, playlistUrl).toString());
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function downloadVideo(video, filePath, videoQuality) {
  if (await fileExists(filePath)) {
    video.file = filePath;
    video.skipped = "file already exists";
    return;
  }

  const masterText = await fetchPlaylist(video.url);
  const selected = parseHighestBandwidthPlaylist(masterText, video.url, videoQuality);
  const playlistUrl = selected?.url ?? video.url;
  const playlistText = selected ? await fetchPlaylist(selected.url) : masterText;
  const segmentUrls = parsePlaylistMediaUrls(playlistText, playlistUrl);

  if (!segmentUrls.length) {
    throw new Error("No HLS media segments found");
  }

  const segments = await mapLimit(segmentUrls, 6, (segmentUrl) => fetchBuffer(segmentUrl));

  await writeFile(filePath, Buffer.concat(segments));
  video.downloadedUrl = playlistUrl;
  video.file = filePath;
  video.segmentCount = segmentUrls.length;
  video.resolution = selected?.resolution;
  video.videoQuality = videoQuality;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const url = productUrl(args.asin, args.site);
  const targetDir = join(args.out, args.site.replace(/[^a-z0-9.-]/gi, "_"), args.asin);
  const assetDirs = {
    gallery: join(targetDir, "gallery"),
    aplus: join(targetDir, "aplus"),
    videos: join(targetDir, "videos")
  };

  console.log(`Fetching ${url}`);
  const { status, text } = await fetchText(url);

  if (status >= 400) {
    throw new Error(`Amazon returned HTTP ${status}. The page may be blocked or unavailable for this site.`);
  }

  if (/captcha|robot check|enter the characters you see below/i.test(text)) {
    throw new Error("Amazon returned a robot check page. Use a lower frequency, browser mode, or a compliant data provider.");
  }

  const { images, videos } = extractPageAssets(text);
  await mkdir(targetDir, { recursive: true });
  await mkdir(assetDirs.gallery, { recursive: true });
  await mkdir(assetDirs.aplus, { recursive: true });
  await mkdir(assetDirs.videos, { recursive: true });

  const metadata = {
    asin: args.asin,
    site: args.site,
    url,
    fetchedAt: new Date().toISOString(),
    count: {
      gallery: images.filter((image) => image.kind === "gallery").length,
      aplus: images.filter((image) => image.kind === "aplus").length,
      videos: videos.length,
      total: images.length + videos.length
    },
    images,
    videos
  };

  if (args.download) {
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index];
      const kindIndex = images.slice(0, index + 1).filter((item) => item.kind === image.kind).length;
      const baseName = `${image.kind}-${String(kindIndex).padStart(2, "0")}`;
      const guessedExt = imageExtension(image.url);
      const preliminaryPath = join(assetDirs[image.kind], `${baseName}${guessedExt}`);

      try {
        if (await fileExists(preliminaryPath)) {
          image.file = preliminaryPath;
          image.skipped = "file already exists";
          console.log(`Skipped existing ${image.kind}: ${image.file}`);
          continue;
        }

        await downloadImage(image, preliminaryPath);
        image.file = preliminaryPath;
        console.log(`Downloaded ${image.kind}: ${image.file}`);
      } catch (error) {
        image.error = error.message;
        console.warn(`Failed ${image.kind}: ${image.url} (${error.message})`);
      }
    }

    for (let index = 0; index < videos.length; index += 1) {
      const video = videos[index];
      const baseName = `video-${String(index + 1).padStart(2, "0")}-${safeFilename(video.title, video.id ?? "untitled")}`;
      const videoPath = join(assetDirs.videos, `${baseName}.ts`);
      const playlistPath = join(assetDirs.videos, `${baseName}.m3u8`);

      try {
        await writeFile(playlistPath, video.url, "utf8");
        video.playlistFile = playlistPath;
        await downloadVideo(video, videoPath, args.videoQuality);
        console.log(`Downloaded video: ${video.file}`);
      } catch (error) {
        video.error = error.message;
        console.warn(`Failed video: ${video.url} (${error.message})`);
      }
    }
  }

  await writeFile(join(targetDir, "metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  console.log(`Found ${metadata.count.gallery} gallery images, ${metadata.count.aplus} A+ images, and ${metadata.count.videos} videos.`);
  console.log(`Saved metadata to ${join(targetDir, "metadata.json")}`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
