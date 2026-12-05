const unblurToggle = document.getElementById("unblurToggle");
const rootFolderInput = document.getElementById("rootFolder");
const engineInfoEl = document.getElementById("engineInfo");
const pageControls = document.getElementById("pageControls");
const clearBtn = document.getElementById("clearBtn");
const statusText = document.getElementById("statusText");

let activeTabId = null;

chrome.storage.local.get(
  { unblurEnabled: true, rootFolder: "YupooDownloads" },
  (cfg) => {
    unblurToggle.checked = Boolean(cfg.unblurEnabled);
    rootFolderInput.value = cfg.rootFolder || "YupooDownloads";
  }
);

chrome.runtime.sendMessage({ type: "GET_ENGINE_INFO" }, (info) => {
  if (!engineInfoEl || !info) return;
  engineInfoEl.textContent =
    info.mode === "native"
      ? `Turbo Native (${info.workers}x)`
      : `Browser (${info.workers}x)`;
});

rootFolderInput.addEventListener("change", () => {
  chrome.storage.local.set({ rootFolder: rootFolderInput.value.trim() || "YupooDownloads" });
});

unblurToggle.addEventListener("change", () => {
  const val = unblurToggle.checked;
  chrome.storage.local.set({ unblurEnabled: val });
  if (activeTabId) {
    chrome.tabs.sendMessage(activeTabId, { type: "POPUP_SET_UNBLUR", value: val }).catch(() => {});
  }
});

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs[0];
  if (!tab || !tab.url || !tab.url.includes("yupoo.com")) {
    return;
  }
  activeTabId = tab.id;
  chrome.tabs.sendMessage(activeTabId, { type: "POPUP_GET_STATE" }, (res) => {
    if (chrome.runtime.lastError || !res) return;
    pageControls.style.display = "block";
    if (res.isAlbumDetail) {
      clearBtn.style.display = "none";
      statusText.textContent = "Album page detected. Click Download to save all original images.";
    } else {
      statusText.textContent = `${res.selectedCount} album(s) selected on this page.`;
    }
  });
});

clearBtn.addEventListener("click", () => {
  if (!activeTabId) return;
  chrome.tabs.sendMessage(activeTabId, { type: "POPUP_DESELECT_ALL" }, () => {
    statusText.textContent = "Selection cleared.";
  });
});

document.getElementById("downloadBtn").addEventListener("click", () => {
  if (!activeTabId) return;
  chrome.tabs.sendMessage(activeTabId, { type: "POPUP_START_DOWNLOAD" }, () => {
    statusText.textContent = "Download started! Check the page toolbar for progress.";
  });
});
