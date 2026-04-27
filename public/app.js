const form = document.querySelector("#scrape-form");
const asinInput = document.querySelector("#asin");
const siteInput = document.querySelector("#site");
const qualityInput = document.querySelector("#video-quality");
const submitButton = document.querySelector("#submit-button");
const statusPill = document.querySelector("#status-pill");
const logsElement = document.querySelector("#logs");
const panels = {
  gallery: document.querySelector("#gallery-panel"),
  aplus: document.querySelector("#aplus-panel"),
  videos: document.querySelector("#videos-panel")
};

let pollTimer = null;

loadResult(asinInput.value.trim().toUpperCase(), siteInput.value.trim().toLowerCase()).catch(() => {});

document.querySelectorAll(".tab").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((tab) => tab.classList.remove("active"));
    document.querySelectorAll(".result-panel").forEach((panel) => panel.classList.remove("active"));
    button.classList.add("active");
    document.querySelector(`#${button.dataset.tab}-panel`).classList.add("active");
  });
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const asin = asinInput.value.trim().toUpperCase();
  const site = siteInput.value.trim().toLowerCase();
  const videoQuality = qualityInput.value;

  setStatus("running");
  submitButton.disabled = true;
  logsElement.textContent = "Starting...\n";

  const response = await fetch("/api/scrape", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ asin, site, videoQuality })
  });

  const payload = await response.json();
  if (!response.ok) {
    logsElement.textContent += `${payload.error}\n`;
    setStatus("failed");
    submitButton.disabled = false;
    return;
  }

  startPolling(asin, site);
});

async function startPolling(asin, site) {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const job = await fetchJson(`/api/job?asin=${encodeURIComponent(asin)}&site=${encodeURIComponent(site)}`);
    renderJob(job);

    if (job.status === "completed" || job.status === "failed") {
      clearInterval(pollTimer);
      submitButton.disabled = false;
      setStatus(job.status);
      await loadResult(asin, site);
    }
  }, 1500);
}

function renderJob(job) {
  setStatus(job.status);
  logsElement.textContent = Array.isArray(job.logs) ? job.logs.join("") : "";
  logsElement.scrollTop = logsElement.scrollHeight;
}

async function loadResult(asin, site) {
  const metadata = await fetchJson(`/api/result?asin=${encodeURIComponent(asin)}&site=${encodeURIComponent(site)}`);
  if (metadata.error) return;

  document.querySelector("#gallery-count").textContent = metadata.count?.gallery ?? 0;
  document.querySelector("#aplus-count").textContent = metadata.count?.aplus ?? 0;
  document.querySelector("#video-count").textContent = metadata.count?.videos ?? 0;
  document.querySelector("#output-path").textContent = `downloads/${site}/${asin}`;

  renderImages(panels.gallery, metadata.images?.filter((image) => image.kind === "gallery") ?? []);
  renderImages(panels.aplus, metadata.images?.filter((image) => image.kind === "aplus") ?? []);
  renderVideos(panels.videos, metadata.videos ?? []);
}

function renderImages(container, images) {
  if (!images.length) {
    container.innerHTML = '<div class="empty">暂无图片</div>';
    return;
  }

  container.innerHTML = `<div class="asset-grid">${images.map((image, index) => {
    const src = toPublicPath(image.file);
    return `
      <article class="asset-card">
        <img src="${escapeHtml(src)}" alt="">
        <div class="asset-body">
          <strong>${String(index + 1).padStart(2, "0")}</strong>
          <span>${escapeHtml(image.variant ?? image.source ?? "")}</span>
        </div>
      </article>
    `;
  }).join("")}</div>`;
}

function renderVideos(container, videos) {
  if (!videos.length) {
    container.innerHTML = '<div class="empty">暂无视频</div>';
    return;
  }

  container.innerHTML = `<div class="asset-grid">${videos.map((video, index) => {
    const src = toPublicPath(video.file);
    const poster = toPublicPath(video.posterFile) || video.posterUrl || "";
    return `
      <article class="asset-card">
        ${poster ? `<img src="${escapeHtml(poster)}" alt="">` : '<div class="empty">无封面</div>'}
        <div class="asset-body">
          <strong>${String(index + 1).padStart(2, "0")} ${escapeHtml(video.title ?? "")}</strong>
          <span>${escapeHtml(video.duration ?? "")} ${escapeHtml(video.resolution ?? "")}</span>
          ${video.file ? `<span><a href="${escapeHtml(src)}" target="_blank" rel="noreferrer">打开视频文件</a></span>` : '<span>下载失败</span>'}
        </div>
      </article>
    `;
  }).join("")}</div>`;
}

function toPublicPath(filePath) {
  if (!filePath) return "";
  return `/${filePath.replaceAll("\\", "/")}`;
}

function setStatus(status) {
  statusPill.className = `status-pill ${status}`;
  statusPill.textContent = status ? status[0].toUpperCase() + status.slice(1) : "Idle";
}

async function fetchJson(url) {
  const response = await fetch(url);
  return response.json();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
