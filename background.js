const REFERER_RULE_ID = 1001;
const NATIVE_URL = "http://127.0.0.1:48921";

let downloadQueue = [];
let activeDownloads = 0;
let maxConcurrency = 3;
let isCancelled = false;
let nativePollTimer = null;

let currentJob = {
  running: false,
  total: 0,
  completed: 0,
  failed: 0,
  skipped: 0,
  workers: 3,
  mode: "browser",
  tabId: null
};

function getAdaptiveConcurrency(mode = "browser") {
  const cores = navigator.hardwareConcurrency || 2;
  const mem = navigator.deviceMemory || 4;

  if (cores <= 2 || mem <= 2) {
    return 1;
  }
  if (mode === "native") {
    if (cores <= 4) return 4;
    if (cores <= 8) return 6;
    return 8; // Safe anti-ban ceiling
  }
  // Browser mode
  if (cores <= 4) return 3;
  if (cores <= 8) return 4;
  return 5;
}

async function checkNativeHelper() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 400);
  try {
    const resp = await fetch(`${NATIVE_URL}/health`, {
      method: "GET",
      signal: controller.signal
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function setPhotoRefererRule(refererOrigin) {
  const referer = refererOrigin.endsWith("/") ? refererOrigin : `${refererOrigin}/`;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [REFERER_RULE_ID],
      addRules: [
        {
          id: REFERER_RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              {
                header: "Referer",
                operation: "set",
                value: referer
              }
            ]
          },
          condition: {
            urlFilter: "||photo.yupoo.com/",
            resourceTypes: ["xmlhttprequest", "other", "image"]
          }
        }
      ]
    });
  } catch (err) {
    console.warn("Failed to set DNR referer rule:", err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setPhotoRefererRule("https://x.yupoo.com/");
});
chrome.runtime.onStartup.addListener(() => {
  setPhotoRefererRule("https://x.yupoo.com/");
});

function sanitizePathPart(name, fallback = "item") {
  if (!name || typeof name !== "string") return fallback;
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return cleaned ? cleaned.slice(0, 100) : fallback;
}

function getFileExtension(url, contentType, fallbackName) {
  if (contentType) {
    if (contentType.includes("png")) return "png";
    if (contentType.includes("webp")) return "webp";
    if (contentType.includes("gif")) return "gif";
    if (contentType.includes("jpeg") || contentType.includes("jpg")) return "jpg";
  }
  const matchUrl = url.match(/\.([a-zA-Z0-9]{2,5})(?:[?#]|$)/);
  if (matchUrl) return matchUrl[1].toLowerCase();
  if (fallbackName) {
    const matchName = fallbackName.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (matchName) return matchName[1].toLowerCase();
  }
  return "jpg";
}

function buildFilename(rootFolder, albumFolder, rawName, index, url, contentType) {
  const ext = getFileExtension(url, contentType, rawName);
  let base = rawName ? rawName.replace(/\.[a-zA-Z0-9]{2,5}$/i, "") : "";
  base = sanitizePathPart(base, `img_${String(index + 1).padStart(3, "0")}`);
  const prefix = String(index + 1).padStart(3, "0");
  return `${rootFolder}/${albumFolder}/${prefix}_${base}.${ext}`;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x4000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function notifyProgress() {
  chrome.storage.local.set({ downloadJob: currentJob });
  if (currentJob.tabId !== null) {
    chrome.tabs.sendMessage(currentJob.tabId, {
      type: "DOWNLOAD_PROGRESS",
      job: currentJob
    }).catch(() => {});
  }
}

async function fetchAndSaveFile(task) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (isCancelled) return { ok: false, error: "Cancelled" };
    try {
      const resp = await fetch(task.url, {
        method: "GET",
        credentials: "omit",
        cache: "no-store"
      });
      if (!resp.ok) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400 + Math.random() * 400));
          continue;
        }
        return { ok: false, error: `HTTP ${resp.status}` };
      }
      const contentType = (resp.headers.get("content-type") || "").toLowerCase();
      if (!contentType.startsWith("image/")) {
        return { ok: false, error: `Invalid content-type: ${contentType}` };
      }

      const buffer = await resp.arrayBuffer();
      const base64 = arrayBufferToBase64(buffer);
      const mime = contentType.split(";")[0].trim() || "image/jpeg";
      const dataUrl = `data:${mime};base64,${base64}`;
      const filename = buildFilename(
        task.rootFolder,
        task.albumFolder,
        task.rawName,
        task.index,
        task.url,
        mime
      );

      return await new Promise((resolve) => {
        chrome.downloads.download(
          {
            url: dataUrl,
            filename,
            conflictAction: "uniquify",
            saveAs: false
          },
          (downloadId) => {
            if (chrome.runtime.lastError || !downloadId) {
              resolve({ ok: false, error: chrome.runtime.lastError?.message || "Download failed" });
              return;
            }
            const onChanged = (delta) => {
              if (delta.id !== downloadId) return;
              if (delta.state && delta.state.current === "complete") {
                chrome.downloads.onChanged.removeListener(onChanged);
                resolve({ ok: true });
              } else if (delta.state && delta.state.current === "interrupted") {
                chrome.downloads.onChanged.removeListener(onChanged);
                resolve({ ok: false, error: delta.error?.current || "Interrupted" });
              }
            };
            chrome.downloads.onChanged.addListener(onChanged);
          }
        );
      });
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return { ok: false, error: err?.message || "Fetch error" };
    }
  }
  return { ok: false, error: "Failed" };
}

async function processQueue() {
  while (!isCancelled && activeDownloads < maxConcurrency && downloadQueue.length > 0) {
    const task = downloadQueue.shift();
    activeDownloads++;
    notifyProgress();

    fetchAndSaveFile(task)
      .then((res) => {
        if (res.ok) {
          currentJob.completed++;
        } else {
          currentJob.failed++;
        }
      })
      .finally(() => {
        activeDownloads--;
        if (downloadQueue.length === 0 && activeDownloads === 0) {
          currentJob.running = false;
        }
        notifyProgress();
        if (!isCancelled) {
          processQueue();
        }
      });
  }

  if (isCancelled && activeDownloads === 0) {
    downloadQueue = [];
    currentJob.running = false;
    notifyProgress();
  }
}

function startNativePolling() {
  if (nativePollTimer) clearInterval(nativePollTimer);
  nativePollTimer = setInterval(async () => {
    try {
      const resp = await fetch(`${NATIVE_URL}/status`);
      if (!resp.ok) throw new Error("Status error");
      const status = await resp.json();
      currentJob = {
        ...currentJob,
        running: status.running,
        total: status.total,
        completed: status.completed,
        failed: status.failed,
        skipped: status.skipped,
        workers: status.workers,
        mode: "native"
      };
      notifyProgress();
      if (!status.running) {
        clearInterval(nativePollTimer);
        nativePollTimer = null;
      }
    } catch {
      clearInterval(nativePollTimer);
      nativePollTimer = null;
      currentJob.running = false;
      notifyProgress();
    }
  }, 400);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_ENGINE_INFO") {
    checkNativeHelper().then((health) => {
      if (health && health.ok) {
        const workers = getAdaptiveConcurrency("native");
        sendResponse({ mode: "native", workers, cpuCount: health.cpuCount });
      } else {
        const workers = getAdaptiveConcurrency("browser");
        sendResponse({
          mode: "browser",
          workers,
          cpuCount: navigator.hardwareConcurrency || 2
        });
      }
    });
    return true;
  }

  if (message.type === "START_BATCH_DOWNLOAD") {
    const { items, refererOrigin, rootFolder = "YupooDownloads", skipped = 0 } = message;
    if (!Array.isArray(items) || items.length === 0) {
      sendResponse({ ok: false, error: "No items to download" });
      return true;
    }

    isCancelled = false;
    const safeRoot = sanitizePathPart(rootFolder, "YupooDownloads");
    const tabId = sender.tab ? sender.tab.id : currentJob.tabId;

    checkNativeHelper().then(async (health) => {
      if (health && health.ok) {
        const workers = getAdaptiveConcurrency("native");
        try {
          const resp = await fetch(`${NATIVE_URL}/download`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              items,
              refererOrigin: refererOrigin || "https://x.yupoo.com/",
              rootFolder: safeRoot,
              skipped,
              workers
            })
          });
          if (resp.ok) {
            currentJob = {
              running: true,
              total: items.length,
              completed: 0,
              failed: 0,
              skipped,
              workers,
              mode: "native",
              tabId
            };
            notifyProgress();
            startNativePolling();
            sendResponse({ ok: true, mode: "native", workers });
            return;
          }
        } catch {}
      }

      // Fallback to Browser Adaptive Mode
      maxConcurrency = getAdaptiveConcurrency("browser");
      await setPhotoRefererRule(refererOrigin || "https://x.yupoo.com/");

      const queued = items.map((item) => ({
        url: item.url,
        rootFolder: safeRoot,
        albumFolder: sanitizePathPart(item.albumTitle, "album"),
        rawName: item.name,
        index: item.index ?? 0
      }));

      downloadQueue.push(...queued);
      currentJob = {
        running: true,
        total: (currentJob.running ? currentJob.total : 0) + queued.length,
        completed: currentJob.running ? currentJob.completed : 0,
        failed: currentJob.running ? currentJob.failed : 0,
        skipped,
        workers: maxConcurrency,
        mode: "browser",
        tabId
      };
      notifyProgress();
      processQueue();
      sendResponse({ ok: true, mode: "browser", workers: maxConcurrency });
    });

    return true;
  }

  if (message.type === "CANCEL_BATCH_DOWNLOAD") {
    isCancelled = true;
    downloadQueue = [];
    if (currentJob.mode === "native") {
      fetch(`${NATIVE_URL}/cancel`, { method: "POST" }).catch(() => {});
    }
    if (activeDownloads === 0 && currentJob.mode !== "native") {
      currentJob.running = false;
      notifyProgress();
    }
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "GET_JOB_STATUS") {
    sendResponse({ job: currentJob });
    return true;
  }
});
