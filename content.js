(() => {
  if (window.__yupooDownloaderInitialized) return;
  window.__yupooDownloaderInitialized = true;

  const isAlbumDetailPage = () => /\/albums\/\d+/.test(window.location.pathname);

  let unblurEnabled = true;
  let imageQuality = "original"; // "original" | "medium" | "small"
  let themePreference = "auto"; // "auto" | "light" | "dark"
  let selectedAlbums = new Map();
  let isScanning = false;
  let hostEl = null;
  let shadowRoot = null;

  const darkMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const $ = (id) => (shadowRoot ? shadowRoot.getElementById(id) : null);

  chrome.storage.local.get(
    { unblurEnabled: true, imageQuality: "original", themePreference: "auto" },
    (res) => {
      unblurEnabled = Boolean(res.unblurEnabled);
      imageQuality = ["original", "medium", "small"].includes(res.imageQuality)
        ? res.imageQuality
        : "original";
      themePreference = ["auto", "light", "dark"].includes(res.themePreference)
        ? res.themePreference
        : "auto";
      applyUnblurState();
      applyQualityState();
      applyThemeState();
    }
  );

  function applyUnblurState() {
    if (unblurEnabled) {
      document.documentElement.classList.add("yupoo-unblur-active");
    } else {
      document.documentElement.classList.remove("yupoo-unblur-active");
    }
    const toggle = $("yupoo-dl-unblur-toggle");
    if (toggle) toggle.checked = unblurEnabled;
  }

  function applyThemeState() {
    const bar = $("yupoo-dl-toolbar");
    if (!bar) return;
    const resolved =
      themePreference === "auto"
        ? darkMediaQuery.matches
          ? "dark"
          : "light"
        : themePreference;
    bar.setAttribute("data-theme", resolved);

    const themeBtn = $("yupoo-dl-theme-btn");
    if (themeBtn) {
      const labels = { auto: "Theme: Auto (System)", light: "Theme: Light", dark: "Theme: Dark" };
      themeBtn.title = labels[themePreference] || "Toggle theme";
      themeBtn.setAttribute("data-mode", themePreference);
    }
  }

  darkMediaQuery.addEventListener("change", () => {
    if (themePreference === "auto") applyThemeState();
  });

  function applyQualityState() {
    if (!shadowRoot) return;
    shadowRoot.querySelectorAll(".yd-seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.quality === imageQuality);
    });
  }

  function normalizeUrl(url) {
    if (!url) return "";
    if (url.startsWith("//")) return window.location.protocol + url;
    if (url.startsWith("/")) return window.location.origin + url;
    return url;
  }

  function isIgnoredImage(img, url) {
    if (!url || !url.includes("photo.yupoo.com")) return true;
    if (url.includes("icon-lock") || url.includes("empty.png")) return true;
    if (img.classList?.contains("album__lock") || img.classList?.contains("album3__lock")) return true;
    if (img.id === "album__lock") return true;
    return false;
  }

  function resolveUrlForQuality(originUrl, previewUrl, quality = imageQuality) {
    const best = originUrl || previewUrl;
    if (!best) return "";
    if (quality === "original") return best;

    const sizePattern = /\/(big|medium|small|raw|origin)\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i;
    if (quality === "medium") {
      if (sizePattern.test(best)) {
        return best.replace(sizePattern, "/medium.$2$3");
      }
      return previewUrl && previewUrl !== originUrl ? previewUrl : best;
    }

    if (quality === "small") {
      if (sizePattern.test(best)) {
        return best.replace(sizePattern, "/small.$2$3");
      }
      if (previewUrl && sizePattern.test(previewUrl)) {
        return previewUrl.replace(sizePattern, "/small.$2$3");
      }
      return previewUrl || best;
    }

    return best;
  }

  function extractImagesFromDoc(doc, albumTitle, quality = imageQuality) {
    const imgs = doc.querySelectorAll(
      "img[data-origin-src], img.image__img, .showalbum__children img, .image__imagewrap img, .showalbum__image img"
    );
    const seen = new Set();
    const results = [];

    imgs.forEach((img) => {
      const originSrc = normalizeUrl(img.getAttribute("data-origin-src") || "");
      const previewSrc = normalizeUrl(
        img.getAttribute("data-src") ||
          img.getAttribute("data-lazy-src") ||
          img.getAttribute("src") ||
          ""
      );
      const url = resolveUrlForQuality(originSrc, previewSrc, quality);
      if (isIgnoredImage(img, url)) return;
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
    return Array.from(
      document.querySelectorAll("a.album3__main, a.album__main, .album3__main, .album__main")
    );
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

    let coverOrigin = "";
    let coverPreview = "";
    const coverImgs = card.querySelectorAll(
      ".album__img, .album3__img, .album__imgwrap img, .album3__squareWrap img, img"
    );
    for (const img of coverImgs) {
      const origin = normalizeUrl(img.getAttribute("data-origin-src") || "");
      const preview = normalizeUrl(
        img.getAttribute("data-src") ||
          img.getAttribute("data-lazy-src") ||
          img.getAttribute("src") ||
          ""
      );
      const candidate = origin || preview;
      if (!isIgnoredImage(img, candidate)) {
        coverOrigin = origin;
        coverPreview = preview;
        break;
      }
    }

    let photoCount = null;
    const countEl = card.querySelector(
      ".album__photonumber, .album3__photonumber, .album__num, .album3__num"
    );
    if (countEl) {
      const parsed = parseInt(countEl.textContent.trim(), 10);
      if (!Number.isNaN(parsed) && parsed >= 0) photoCount = parsed;
    } else {
      const spans = card.querySelectorAll(".album__imgwrap span, .album3__squareWrap span");
      for (const sp of spans) {
        const txt = sp.textContent.trim();
        if (/^\d{1,5}$/.test(txt)) {
          photoCount = parseInt(txt, 10);
          break;
        }
      }
    }

    return { key, url: href, title, coverOrigin, coverPreview, photoCount };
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
        refreshEngineBadge();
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
    refreshEngineBadge();
  }

  function refreshEngineBadge() {
    chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
      if (chrome.runtime.lastError || !info) return;
      const badge = $("yupoo-dl-engine-badge");
      if (!badge) return;
      const nextText = info.mode === "native" ? `Native · ${info.workers}x` : `${info.workers}x`;
      if (badge.textContent !== nextText) {
        badge.textContent = nextText;
      }
    });
  }

  function setStatus(text) {
    const el = $("yupoo-dl-status");
    if (el && el.textContent !== text) el.textContent = text;
  }

  function setSummary(primaryText, subText) {
    const p = $("yupoo-dl-count-primary");
    const s = $("yupoo-dl-count-sub");
    if (p && p.textContent !== primaryText) p.textContent = primaryText;
    if (s && s.textContent !== subText) s.textContent = subText;
  }

  function setProgress(completed, total, active) {
    const container = $("yupoo-dl-progress-container");
    const bar = $("yupoo-dl-progress-bar");
    if (!container || !bar) return;
    if (!active || total <= 0) {
      container.classList.remove("active");
      bar.style.width = "0%";
      return;
    }
    container.classList.add("active");
    const pct = Math.min(100, Math.round((completed / total) * 100));
    bar.style.width = `${pct}%`;
  }

  function getEstimatedSelectedImages() {
    let total = 0;
    let unknownCount = 0;
    for (const album of selectedAlbums.values()) {
      if (typeof album.photoCount === "number") {
        total += album.photoCount;
      } else {
        unknownCount++;
      }
    }
    return { total, unknownCount };
  }

  function updateToolbarCounts() {
    const dlBtn = $("yupoo-dl-start-btn");
    const clearBtn = $("yupoo-dl-deselect-all");
    if (isAlbumDetailPage()) {
      const count = extractImagesFromDoc(document, "").length;
      setSummary(`${count} ${count === 1 ? "image" : "images"}`, "on this album page");
      if (dlBtn) {
        const nextText =
          count > 0 ? `Download ${count} ${count === 1 ? "image" : "images"}` : "No images found";
        if (dlBtn.textContent !== nextText) dlBtn.textContent = nextText;
        dlBtn.disabled = count === 0 || isScanning;
      }
    } else {
      const count = selectedAlbums.size;
      const { total, unknownCount } = getEstimatedSelectedImages();
      const primaryText =
        count === 0
          ? "0 images"
          : total > 0
            ? unknownCount > 0
              ? `~${total}+ images`
              : `~${total} images`
            : `${count} ${count === 1 ? "album" : "albums"}`;
      const subText =
        count === 0
          ? "Select albums to download"
          : total > 0
            ? `from ${count} selected ${count === 1 ? "album" : "albums"}`
            : "image count resolved on scan";

      setSummary(primaryText, subText);
      if (dlBtn) {
        const nextText =
          count === 0
            ? "Select albums to download"
            : total > 0
              ? `Download ~${total} images`
              : `Download ${count} ${count === 1 ? "album" : "albums"}`;
        if (dlBtn.textContent !== nextText) dlBtn.textContent = nextText;
        dlBtn.disabled = count === 0 || isScanning;
      }
      if (clearBtn) {
        const nextDisplay = count > 0 ? "inline-flex" : "none";
        if (clearBtn.style.display !== nextDisplay) clearBtn.style.display = nextDisplay;
      }
    }
  }

  async function collectTargetImages() {
    if (isAlbumDetailPage()) {
      const titleEl = document.querySelector(".showalbumheader__gallerytitle");
      const albumTitle = titleEl?.textContent?.trim() || document.title || "album";
      setStatus("Collecting images...");
      try {
        const res = await fetchAlbumImages(window.location.href, albumTitle);
        if (res.ok && res.images.length > 0) {
          return { items: res.images, skipped: 0, coverOnly: 0 };
        }
      } catch {}
      const domImages = extractImagesFromDoc(document, albumTitle);
      return {
        items: domImages,
        skipped: domImages.length > 0 ? 0 : 1,
        coverOnly: 0
      };
    }

    const targets = Array.from(selectedAlbums.values());
    if (targets.length === 0) return { items: [], skipped: 0, coverOnly: 0 };

    isScanning = true;
    updateToolbarCounts();
    refreshEngineBadge();

    const allItems = [];
    let skipped = 0;
    let coverOnly = 0;

    for (let i = 0; i < targets.length; i++) {
      const album = targets[i];
      setStatus(`Scanning ${i + 1} of ${targets.length}: ${album.title}`);
      setProgress(i + 1, targets.length, true);
      const fallbackUrl = resolveUrlForQuality(album.coverOrigin, album.coverPreview);
      try {
        const res = await fetchAlbumImages(album.url, album.title);
        if (res.ok && res.images.length > 0) {
          allItems.push(...res.images);
        } else if (fallbackUrl) {
          allItems.push({
            url: fallbackUrl,
            name: `${album.title}_cover`,
            albumTitle: album.title,
            index: 0
          });
          coverOnly++;
        } else {
          skipped++;
        }
      } catch {
        if (fallbackUrl) {
          allItems.push({
            url: fallbackUrl,
            name: `${album.title}_cover`,
            albumTitle: album.title,
            index: 0
          });
          coverOnly++;
        } else {
          skipped++;
        }
      }
      setSummary(`${allItems.length} images found`, `scanning ${i + 1} of ${targets.length} albums`);
    }

    isScanning = false;
    updateToolbarCounts();
    refreshEngineBadge();
    return { items: allItems, skipped, coverOnly };
  }

  async function handleStartDownload() {
    const { items, skipped, coverOnly } = await collectTargetImages();
    if (items.length === 0) {
      setProgress(0, 0, false);
      setStatus(
        skipped > 0
          ? `No images found (${skipped} album(s) locked/404).`
          : "No images found."
      );
      return;
    }

    setSummary(
      `${items.length} ${items.length === 1 ? "image" : "images"}`,
      isAlbumDetailPage()
        ? "on this album page"
        : `from ${selectedAlbums.size} selected ${selectedAlbums.size === 1 ? "album" : "albums"}`
    );

    chrome.storage.local.get({ rootFolder: "YupooDownloads" }, (cfg) => {
      const coverNote = coverOnly > 0 ? ` · ${coverOnly} locked (cover only)` : "";
      setStatus(`Starting download of ${items.length} images${coverNote}`);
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
            const label = resp.mode === "native" ? "Native" : "Browser";
            setProgress(0, items.length, true);
            setStatus(`${label} (${resp.workers}x) · 0 of ${items.length}${coverNote}`);
          }
        }
      );
    });
  }

  function getPanelStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        right: 20px;
        bottom: 20px;
        z-index: 2147483647;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }

      *, *::before, *::after {
        box-sizing: border-box;
      }

      #yupoo-dl-toolbar {
        --yd-bg: #ffffff;
        --yd-header-bg: #f9fafb;
        --yd-surface: #f4f4f5;
        --yd-hover: rgba(0, 0, 0, 0.06);
        --yd-border: #e4e4e7;
        --yd-text: #18181b;
        --yd-muted: #71717a;
        --yd-btn-bg: #18181b;
        --yd-btn-hover: #27272a;
        --yd-btn-text: #ffffff;
        --yd-accent: #2563eb;
        --yd-switch-off: #d4d4d8;
        --yd-shadow: 0 10px 30px rgba(0, 0, 0, 0.12), 0 1px 4px rgba(0, 0, 0, 0.06);

        width: 300px;
        background: var(--yd-bg);
        color: var(--yd-text);
        border: 1px solid var(--yd-border);
        border-radius: 12px;
        box-shadow: var(--yd-shadow);
        font-size: 13px;
        line-height: 1.4;
        overflow: hidden;
      }

      #yupoo-dl-toolbar[data-theme="dark"] {
        --yd-bg: #141416;
        --yd-header-bg: #19191c;
        --yd-surface: #222226;
        --yd-hover: rgba(255, 255, 255, 0.08);
        --yd-border: rgba(255, 255, 255, 0.11);
        --yd-text: #f4f4f5;
        --yd-muted: #a1a1aa;
        --yd-btn-bg: #f4f4f5;
        --yd-btn-hover: #e4e4e7;
        --yd-btn-text: #141416;
        --yd-accent: #3b82f6;
        --yd-switch-off: #3f3f46;
        --yd-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), 0 1px 4px rgba(0, 0, 0, 0.35);
      }

      #yupoo-dl-toolbar.collapsed .yd-body {
        display: none;
      }

      #yupoo-dl-toolbar.collapsed .yd-chevron {
        transform: rotate(180deg);
      }

      #yupoo-dl-toolbar.collapsed .yd-header {
        border-bottom-color: transparent;
      }

      .yd-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 12px 10px 14px;
        background: var(--yd-header-bg);
        border-bottom: 1px solid var(--yd-border);
        cursor: pointer;
        user-select: none;
      }

      .yd-title {
        font-weight: 600;
        font-size: 13px;
        color: var(--yd-text);
        letter-spacing: -0.01em;
        white-space: nowrap;
      }

      .yd-header-right {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .yd-engine {
        font-size: 11px;
        font-weight: 500;
        color: var(--yd-muted);
        margin-right: 4px;
        font-variant-numeric: tabular-nums;
      }

      .yd-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 6px;
        background: transparent;
        border: none;
        color: var(--yd-muted);
        cursor: pointer;
        padding: 0;
        transition: background 0.14s ease, color 0.14s ease;
      }

      .yd-icon-btn:hover {
        background: var(--yd-hover);
        color: var(--yd-text);
      }

      .yd-icon-btn svg {
        width: 15px;
        height: 15px;
        transition: transform 0.16s ease;
      }

      .yd-theme-btn .icon-sun,
      .yd-theme-btn .icon-moon,
      .yd-theme-btn .icon-auto {
        display: none;
      }
      .yd-theme-btn[data-mode="auto"] .icon-auto { display: block; }
      .yd-theme-btn[data-mode="light"] .icon-sun { display: block; }
      .yd-theme-btn[data-mode="dark"] .icon-moon { display: block; }

      .yd-body {
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .yd-summary {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 8px;
      }

      .yd-count-primary {
        font-size: 20px;
        font-weight: 700;
        letter-spacing: -0.02em;
        line-height: 1.15;
        color: var(--yd-text);
        font-variant-numeric: tabular-nums;
      }

      .yd-count-sub {
        font-size: 12px;
        color: var(--yd-muted);
        margin-top: 2px;
        font-variant-numeric: tabular-nums;
      }

      .yd-clear-btn {
        display: inline-flex;
        align-items: center;
        background: transparent;
        border: 1px solid transparent;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
        font-weight: 500;
        color: var(--yd-muted);
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease;
      }

      .yd-clear-btn:hover {
        background: var(--yd-hover);
        color: var(--yd-text);
      }

      .yd-section {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 10px 0;
        border-top: 1px solid var(--yd-border);
        border-bottom: 1px solid var(--yd-border);
      }

      .yd-quality-row {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .yd-label {
        font-size: 12px;
        font-weight: 500;
        color: var(--yd-muted);
      }

      .yd-segmented {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        background: var(--yd-surface);
        padding: 3px;
        border-radius: 8px;
        border: 1px solid var(--yd-border);
        gap: 2px;
      }

      .yd-seg-btn {
        appearance: none;
        border: none;
        background: transparent;
        color: var(--yd-muted);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 500;
        padding: 5px 6px;
        border-radius: 6px;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
      }

      .yd-seg-btn:hover:not(.active) {
        color: var(--yd-text);
      }

      .yd-seg-btn.active {
        background: var(--yd-bg);
        color: var(--yd-text);
        font-weight: 600;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }

      .yd-switch {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12.5px;
        color: var(--yd-text);
        cursor: pointer;
        user-select: none;
      }

      .yd-switch-control {
        position: relative;
        width: 34px;
        height: 19px;
        flex-shrink: 0;
      }

      .yd-switch-control input {
        opacity: 0;
        width: 0;
        height: 0;
        position: absolute;
      }

      .yd-switch-slider {
        position: absolute;
        inset: 0;
        background: var(--yd-switch-off);
        border-radius: 99px;
        transition: background 0.16s ease;
      }

      .yd-switch-slider::before {
        content: "";
        position: absolute;
        width: 15px;
        height: 15px;
        left: 2px;
        top: 2px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
        transition: transform 0.16s ease;
      }

      .yd-switch-control input:checked + .yd-switch-slider {
        background: var(--yd-accent);
      }

      .yd-switch-control input:checked + .yd-switch-slider::before {
        transform: translateX(15px);
      }

      .yd-btn {
        appearance: none;
        width: 100%;
        padding: 9px 12px;
        border-radius: 8px;
        border: 1px solid transparent;
        font-family: inherit;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.14s ease, color 0.14s ease, opacity 0.14s ease;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }

      .yd-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }

      .yd-btn-primary {
        background: var(--yd-btn-bg);
        color: var(--yd-btn-text);
      }

      .yd-btn-primary:hover:not(:disabled) {
        background: var(--yd-btn-hover);
        color: var(--yd-btn-text);
      }

      .yd-btn-danger {
        background: transparent;
        border-color: var(--yd-border);
        color: #ef4444;
      }

      .yd-btn-danger:hover:not(:disabled) {
        background: rgba(239, 68, 68, 0.1);
        border-color: rgba(239, 68, 68, 0.35);
        color: #ef4444;
      }

      .yd-progress-container {
        display: none;
        flex-direction: column;
        gap: 6px;
      }

      .yd-progress-container.active {
        display: flex;
      }

      .yd-progress-wrap {
        width: 100%;
        height: 3px;
        background: var(--yd-border);
        border-radius: 99px;
        overflow: hidden;
      }

      .yd-progress-bar {
        height: 100%;
        width: 0%;
        background: var(--yd-accent);
        transition: width 0.18s ease;
      }

      .yd-status {
        font-size: 11.5px;
        color: var(--yd-muted);
        line-height: 1.4;
        word-break: break-word;
        font-variant-numeric: tabular-nums;
      }

      .yd-status:empty {
        display: none;
      }
    `;
  }

  function createToolbar() {
    if (document.getElementById("yupoo-dl-host")) return;

    hostEl = document.createElement("div");
    hostEl.id = "yupoo-dl-host";
    shadowRoot = hostEl.attachShadow({ mode: "open" });

    const styleEl = document.createElement("style");
    styleEl.textContent = getPanelStyles();
    shadowRoot.appendChild(styleEl);

    const bar = document.createElement("div");
    bar.id = "yupoo-dl-toolbar";
    bar.innerHTML = `
      <div class="yd-header" id="yupoo-dl-header">
        <span class="yd-title">Yupoo Downloader</span>
        <div class="yd-header-right">
          <span class="yd-engine" id="yupoo-dl-engine-badge"></span>
          <button class="yd-icon-btn yd-theme-btn" id="yupoo-dl-theme-btn" data-mode="auto" title="Theme: Auto (System)">
            <svg class="icon-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
              <line x1="8" y1="21" x2="16" y2="21"></line>
              <line x1="12" y1="17" x2="12" y2="21"></line>
            </svg>
            <svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="5"></circle>
              <line x1="12" y1="1" x2="12" y2="3"></line>
              <line x1="12" y1="21" x2="12" y2="23"></line>
              <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
              <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
              <line x1="1" y1="12" x2="3" y2="12"></line>
              <line x1="21" y1="12" x2="23" y2="12"></line>
              <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
              <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
            </svg>
            <svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
            </svg>
          </button>
          <button class="yd-icon-btn" id="yupoo-dl-collapse-btn" title="Minimize / Expand">
            <svg class="yd-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
        </div>
      </div>
      <div class="yd-body">
        <div class="yd-summary">
          <div>
            <div class="yd-count-primary" id="yupoo-dl-count-primary">0 images</div>
            <div class="yd-count-sub" id="yupoo-dl-count-sub">Select albums to download</div>
          </div>
          ${isAlbumDetailPage() ? "" : '<button class="yd-clear-btn" id="yupoo-dl-deselect-all" style="display:none;">Clear</button>'}
        </div>
        <div class="yd-section">
          <div class="yd-quality-row">
            <span class="yd-label">Image quality</span>
            <div class="yd-segmented" role="group" aria-label="Image quality">
              <button type="button" class="yd-seg-btn active" data-quality="original">Original</button>
              <button type="button" class="yd-seg-btn" data-quality="medium">Medium</button>
              <button type="button" class="yd-seg-btn" data-quality="small">Preview</button>
            </div>
          </div>
          <label class="yd-switch">
            <span>Show blurred &amp; locked photos</span>
            <span class="yd-switch-control">
              <input type="checkbox" id="yupoo-dl-unblur-toggle" ${unblurEnabled ? "checked" : ""}>
              <span class="yd-switch-slider"></span>
            </span>
          </label>
        </div>
        <button class="yd-btn yd-btn-primary" id="yupoo-dl-start-btn">Select albums to download</button>
        <button class="yd-btn yd-btn-danger" id="yupoo-dl-cancel-btn" style="display:none;">Cancel download</button>
        <div class="yd-progress-container" id="yupoo-dl-progress-container">
          <div class="yd-progress-wrap">
            <div class="yd-progress-bar" id="yupoo-dl-progress-bar"></div>
          </div>
        </div>
        <div class="yd-status" id="yupoo-dl-status"></div>
      </div>
    `;

    shadowRoot.appendChild(bar);
    document.body.appendChild(hostEl);

    $("yupoo-dl-header").addEventListener("click", (e) => {
      if (e.target.closest("#yupoo-dl-theme-btn")) return;
      bar.classList.toggle("collapsed");
    });

    $("yupoo-dl-theme-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      const order = ["auto", "light", "dark"];
      themePreference = order[(order.indexOf(themePreference) + 1) % order.length];
      chrome.storage.local.set({ themePreference });
      applyThemeState();
    });

    shadowRoot.querySelectorAll(".yd-seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        imageQuality = btn.dataset.quality;
        chrome.storage.local.set({ imageQuality });
        applyQualityState();
      });
    });

    $("yupoo-dl-unblur-toggle").addEventListener("change", (e) => {
      unblurEnabled = e.target.checked;
      chrome.storage.local.set({ unblurEnabled });
      applyUnblurState();
    });

    const clearBtn = $("yupoo-dl-deselect-all");
    if (clearBtn) {
      clearBtn.addEventListener("click", clearSelection);
    }

    $("yupoo-dl-start-btn").addEventListener("click", handleStartDownload);
    $("yupoo-dl-cancel-btn").addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "CANCEL_BATCH_DOWNLOAD" });
    });

    applyThemeState();
    applyQualityState();
    updateToolbarCounts();
    refreshEngineBadge();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "DOWNLOAD_PROGRESS") {
      const job = message.job;
      const cancelBtn = $("yupoo-dl-cancel-btn");
      if (cancelBtn) {
        cancelBtn.style.display = job.running ? "block" : "none";
      }
      const done = job.completed + job.failed;
      const pct = job.total > 0 ? Math.round((done / job.total) * 100) : 0;
      const modeLabel = job.mode === "native" ? `Native ${job.workers}x` : `Browser ${job.workers}x`;
      setProgress(done, job.total, job.running);
      if (job.running) {
        setStatus(
          `Downloading ${done} of ${job.total} (${pct}%)${job.failed ? ` · ${job.failed} failed` : ""}`
        );
      } else {
        setStatus(
          `Saved ${job.completed} of ${job.total} images (${modeLabel})` +
            (job.failed ? ` · ${job.failed} failed` : "") +
            (job.skipped ? ` · ${job.skipped} skipped` : "")
        );
      }
      return;
    }

    if (message.type === "POPUP_GET_STATE") {
      sendResponse({
        isAlbumDetail: isAlbumDetailPage(),
        selectedCount: selectedAlbums.size,
        unblurEnabled,
        imageQuality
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

  let observerTimer = null;
  const observer = new MutationObserver((mutations) => {
    const hasExternalMutation = mutations.some(
      (m) => !hostEl || (m.target !== hostEl && !hostEl.contains(m.target))
    );
    if (!hasExternalMutation) return;

    if (observerTimer !== null) return;
    observerTimer = setTimeout(() => {
      observerTimer = null;
      injectCardCheckboxes();
      if (isAlbumDetailPage()) {
        updateToolbarCounts();
      }
    }, 150);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
