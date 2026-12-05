(() => {
  if (window.__yupooDownloaderInitialized) return;
  window.__yupooDownloaderInitialized = true;

  const isAlbumDetailPage = () => /\/albums\/\d+/.test(window.location.pathname);

  let unblurEnabled = true;
  let selectedAlbums = new Map();
  let isScanning = false;

  chrome.storage.local.get({ unblurEnabled: true }, (res) => {
    unblurEnabled = Boolean(res.unblurEnabled);
    applyUnblurState();
  });

  function applyUnblurState() {
    if (unblurEnabled) {
      document.documentElement.classList.add("yupoo-unblur-active");
    } else {
      document.documentElement.classList.remove("yupoo-unblur-active");
    }
    const toggle = document.getElementById("yupoo-dl-unblur-toggle");
    if (toggle) toggle.checked = unblurEnabled;
  }

  function normalizeUrl(url) {
    if (!url) return "";
    if (url.startsWith("//")) return window.location.protocol + url;
    if (url.startsWith("/")) return window.location.origin + url;
    return url;
  }

  function extractImagesFromDoc(doc, albumTitle) {
    const imgs = doc.querySelectorAll("img[data-origin-src], img.image__img[data-src]");
    const seen = new Set();
    const results = [];

    imgs.forEach((img) => {
      const originSrc = img.getAttribute("data-origin-src");
      const fallbackSrc = img.getAttribute("data-src");
      const url = normalizeUrl(originSrc || fallbackSrc || "");
      if (!url || !url.includes("photo.yupoo.com")) return;
      if (seen.has(url)) return;
      seen.add(url);

      results.push({
        url,
        name: img.getAttribute("alt") || "",
        albumTitle,
        index: results.length
      });
    });

    return results;
  }

  function getPaginationUrls(doc, baseUrl) {
    const pageLinks = doc.querySelectorAll('a[href*="page="]');
    const urls = new Set();
    pageLinks.forEach((a) => {
      const href = a.getAttribute("href");
      if (!href) return;
      try {
        const u = new URL(href, baseUrl);
        if (u.searchParams.has("page") && u.searchParams.get("page") !== "1") {
          urls.add(u.toString());
        }
      } catch {}
    });
    return Array.from(urls).slice(0, 20);
  }

  async function fetchAlbumImages(albumUrl, albumTitle) {
    const fullUrl = normalizeUrl(albumUrl);
    const resp = await fetch(fullUrl, { credentials: "include" });
    if (!resp.ok) {
      return { ok: false, status: resp.status, images: [] };
    }
    const html = await resp.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");

    const titleEl = doc.querySelector(".showalbumheader__gallerytitle");
    const resolvedTitle = titleEl?.textContent?.trim() || albumTitle;
    const images = extractImagesFromDoc(doc, resolvedTitle);

    const extraPages = getPaginationUrls(doc, fullUrl);
    for (const pageUrl of extraPages) {
      try {
        const pResp = await fetch(pageUrl, { credentials: "include" });
        if (!pResp.ok) continue;
        const pHtml = await pResp.text();
        const pDoc = parser.parseFromString(pHtml, "text/html");
        const more = extractImagesFromDoc(pDoc, resolvedTitle);
        const existingUrls = new Set(images.map((i) => i.url));
        for (const item of more) {
          if (!existingUrls.has(item.url)) {
            item.index = images.length;
            images.push(item);
            existingUrls.add(item.url);
          }
        }
      } catch {}
    }

    if (images.length === 0) {
      return { ok: false, status: 404, images: [] };
    }
    return { ok: true, status: 200, images };
  }

  function getAlbumCards() {
    return Array.from(document.querySelectorAll("a.album3__main, a.album__main, .album3__main, .album__main"));
  }

  function getCardInfo(card) {
    const href =
      card.getAttribute("href") ||
      card.querySelector("[data-href]")?.getAttribute("data-href") ||
      "";
    const key =
      card.getAttribute("data-album-id") ||
      card.querySelector("[data-albumid]")?.getAttribute("data-albumid") ||
      href;
    const title =
      card.getAttribute("title") ||
      card.querySelector(".album__title, .album3__title, .text_overflow")?.textContent?.trim() ||
      key ||
      "album";
    return { key, url: href, title };
  }

  function injectCardCheckboxes() {
    if (isAlbumDetailPage()) return;
    const cards = getAlbumCards();

    cards.forEach((card) => {
      if (card.dataset.yupooDlBound === "1") return;
      const info = getCardInfo(card);
      if (!info.key || !info.url) return;

      card.dataset.yupooDlBound = "1";
      card.classList.add("yupoo-dl-card");

      const wrap = document.createElement("div");
      wrap.className = "yupoo-dl-check-wrap";
      wrap.title = "Select album";
      wrap.innerHTML = `<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

      if (selectedAlbums.has(info.key)) {
        wrap.classList.add("checked");
        card.classList.add("yupoo-dl-card-selected");
      }

      wrap.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (selectedAlbums.has(info.key)) {
          selectedAlbums.delete(info.key);
          wrap.classList.remove("checked");
          card.classList.remove("yupoo-dl-card-selected");
        } else {
          selectedAlbums.set(info.key, info);
          wrap.classList.add("checked");
          card.classList.add("yupoo-dl-card-selected");
        }
        updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });
      });

      const imgWrap = card.querySelector(".album__imgwrap") || card;
      if (getComputedStyle(imgWrap).position === "static") {
        imgWrap.style.position = "relative";
      }
      imgWrap.appendChild(wrap);
    });
  }

  function clearSelection() {
    selectedAlbums.clear();
    getAlbumCards().forEach((card) => {
      card.classList.remove("yupoo-dl-card-selected");
      const wrap = card.querySelector(".yupoo-dl-check-wrap");
      if (wrap) wrap.classList.remove("checked");
    });
    updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });
  }

  function setStatus(text) {
    const el = document.getElementById("yupoo-dl-status");
    if (el) el.textContent = text;
  }

  function setProgress(completed, total, active) {
    const wrap = document.getElementById("yupoo-dl-progress-wrap");
    const bar = document.getElementById("yupoo-dl-progress-bar");
    if (!wrap || !bar) return;
    if (!active || total <= 0) {
      wrap.classList.remove("active");
      bar.style.width = "0%";
      return;
    }
    wrap.classList.add("active");
    const pct = Math.min(100, Math.round((completed / total) * 100));
    bar.style.width = `${pct}%`;
  }

  function updateToolbarCounts() {
    const dlBtn = document.getElementById("yupoo-dl-start-btn");
    const clearBtn = document.getElementById("yupoo-dl-deselect-all");
    if (isAlbumDetailPage()) {
      const count = extractImagesFromDoc(document, "").length;
      if (dlBtn) {
        dlBtn.textContent = `Download (${count})`;
        dlBtn.disabled = count === 0 || isScanning;
      }
    } else {
      const count = selectedAlbums.size;
      if (dlBtn) {
        dlBtn.textContent = count > 0 ? `Download (${count})` : "Download";
        dlBtn.disabled = count === 0 || isScanning;
      }
      if (clearBtn) {
        clearBtn.style.display = count > 0 ? "block" : "none";
      }
    }
  }

  async function collectTargetImages() {
    if (isAlbumDetailPage()) {
      const titleEl = document.querySelector(".showalbumheader__gallerytitle");
      const albumTitle = titleEl?.textContent?.trim() || document.title || "album";
      setStatus("Collecting original images...");
      const res = await fetchAlbumImages(window.location.href, albumTitle);
      return { items: res.images, skipped: res.ok ? 0 : 1 };
    }

    const targets = Array.from(selectedAlbums.values());
    if (targets.length === 0) return { items: [], skipped: 0 };

    isScanning = true;
    updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });

    const allItems = [];
    let skipped = 0;

    for (let i = 0; i < targets.length; i++) {
      const album = targets[i];
      setStatus(`Scanning ${i + 1}/${targets.length}: ${album.title}`);
      setProgress(i + 1, targets.length, true);
      try {
        const res = await fetchAlbumImages(album.url, album.title);
        if (res.ok && res.images.length > 0) {
          allItems.push(...res.images);
        } else {
          skipped++;
        }
      } catch {
        skipped++;
      }
    }

    isScanning = false;
    updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });
    return { items: allItems, skipped };
  }

  async function handleStartDownload() {
    const { items, skipped } = await collectTargetImages();
    if (items.length === 0) {
      setProgress(0, 0, false);
      setStatus(
        skipped > 0
          ? `No images found (${skipped} album(s) locked/404).`
          : "No images found."
      );
      return;
    }

    chrome.storage.local.get({ rootFolder: "YupooDownloads" }, (cfg) => {
      setStatus(`Starting download (${items.length} images)...`);
      chrome.runtime.sendMessage(
        {
          type: "START_BATCH_DOWNLOAD",
          items,
          skipped,
          refererOrigin: window.location.origin,
          rootFolder: cfg.rootFolder || "YupooDownloads"
        },
        (resp) => {
          if (!resp?.ok) {
            setStatus(`Error: ${resp?.error || "Failed to start download"}`);
          } else {
            const label = resp.mode === "native" ? "Turbo Native" : "Browser";
            setStatus(`${label} (${resp.workers}x): 0/${items.length}...`);
          }
        }
      );
    });
  }

  function createToolbar() {
    if (document.getElementById("yupoo-dl-toolbar")) return;

    const bar = document.createElement("div");
    bar.id = "yupoo-dl-toolbar";
    bar.innerHTML = `
      <div class="yupoo-dl-header" id="yupoo-dl-header">
        <div class="yupoo-dl-title">
          <span class="yupoo-dl-dot"></span>
          <span>Yupoo Downloader</span>
          <span id="yupoo-dl-engine-badge" style="font-size:10px;color:#8b949e;font-weight:400;"></span>
        </div>
        <button class="yupoo-dl-toggle-btn" id="yupoo-dl-collapse-btn" title="Minimize/Expand">_</button>
      </div>
      <div class="yupoo-dl-body">
        <label class="yupoo-dl-switch">
          <span>Unblur &amp; Hide Locks</span>
          <input type="checkbox" id="yupoo-dl-unblur-toggle" ${unblurEnabled ? "checked" : ""}>
        </label>
        <div class="yupoo-dl-row">
          <button class="yupoo-dl-btn yupoo-dl-btn-primary" id="yupoo-dl-start-btn">Download</button>
          ${isAlbumDetailPage() ? "" : '<button class="yupoo-dl-btn" id="yupoo-dl-deselect-all" style="flex:0 0 auto;display:none;">Clear</button>'}
        </div>
        <div class="yupoo-dl-row" id="yupoo-dl-cancel-row" style="display:none;">
          <button class="yupoo-dl-btn yupoo-dl-btn-danger" id="yupoo-dl-cancel-btn">Cancel</button>
        </div>
        <div class="yupoo-dl-progress-wrap" id="yupoo-dl-progress-wrap">
          <div class="yupoo-dl-progress-bar" id="yupoo-dl-progress-bar"></div>
        </div>
        <div class="yupoo-dl-status" id="yupoo-dl-status">
          ${isAlbumDetailPage() ? "Ready to download." : "Select albums and click Download."}
        </div>
      </div>
    `;

    document.body.appendChild(bar);

    document.getElementById("yupoo-dl-header").addEventListener("click", () => {
      bar.classList.toggle("collapsed");
    });

    document.getElementById("yupoo-dl-unblur-toggle").addEventListener("change", (e) => {
      unblurEnabled = e.target.checked;
      chrome.storage.local.set({ unblurEnabled });
      applyUnblurState();
    });

    const clearBtn = document.getElementById("yupoo-dl-deselect-all");
    if (clearBtn) {
      clearBtn.addEventListener("click", clearSelection);
    }

    document.getElementById("yupoo-dl-start-btn").addEventListener("click", handleStartDownload);
    document.getElementById("yupoo-dl-cancel-btn").addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "CANCEL_BATCH_DOWNLOAD" });
    });

    updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "DOWNLOAD_PROGRESS") {
      const job = message.job;
      const cancelRow = document.getElementById("yupoo-dl-cancel-row");
      if (cancelRow) {
        cancelRow.style.display = job.running ? "flex" : "none";
      }
      const done = job.completed + job.failed;
      const modeLabel = job.mode === "native" ? `Native ${job.workers}x` : `Browser ${job.workers}x`;
      setProgress(done, job.total, job.running);
      if (job.running) {
        setStatus(`[${modeLabel}] ${done}/${job.total}${job.failed ? ` (failed: ${job.failed})` : ""}...`);
      } else {
        setStatus(
          `Done (${modeLabel}): ${job.completed} downloaded` +
            (job.failed ? `, ${job.failed} failed` : "") +
            (job.skipped ? `, ${job.skipped} skipped` : "") +
            "."
        );
      }
      return;
    }

    if (message.type === "POPUP_GET_STATE") {
      sendResponse({
        isAlbumDetail: isAlbumDetailPage(),
        selectedCount: selectedAlbums.size,
        unblurEnabled
      });
      return true;
    }

    if (message.type === "POPUP_DESELECT_ALL") {
      clearSelection();
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === "POPUP_START_DOWNLOAD") {
      handleStartDownload();
      sendResponse({ ok: true });
      return true;
    }

    if (message.type === "POPUP_SET_UNBLUR") {
      unblurEnabled = Boolean(message.value);
      chrome.storage.local.set({ unblurEnabled });
      applyUnblurState();
      sendResponse({ ok: true });
      return true;
    }
  });

  createToolbar();
  injectCardCheckboxes();

  const observer = new MutationObserver(() => {
    injectCardCheckboxes();
    if (isAlbumDetailPage()) {
      updateToolbarCounts();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      const badge = document.getElementById("yupoo-dl-engine-badge");
      if (badge && info) {
        badge.textContent = info.mode === "native" ? `• Native ${info.workers}x` : `• Browser ${info.workers}x`;
      }
    });
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
