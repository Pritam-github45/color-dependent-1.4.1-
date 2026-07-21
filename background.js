/**
 * background.js
 * MV3 service worker. Opens the side panel, runs full-site crawls via
 * crawler.js, and captures screenshots of failing/warning elements.
 */
import { crawlSite, requestStop } from './crawler.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});

let crawlInProgress = false;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'WCAG141_START_CRAWL': {
      if (crawlInProgress) {
        sendResponse({ ok: false, error: 'A crawl is already in progress.' });
        return true;
      }
      crawlInProgress = true;
      crawlSite(msg.options, (progress) => {
        chrome.runtime.sendMessage({ type: 'WCAG141_CRAWL_PROGRESS', progress }).catch(() => {});
      }).then((result) => {
        crawlInProgress = false;
        chrome.runtime.sendMessage({ type: 'WCAG141_CRAWL_COMPLETE', result }).catch(() => {});
      }).catch((err) => {
        crawlInProgress = false;
        chrome.runtime.sendMessage({ type: 'WCAG141_CRAWL_ERROR', error: String(err && err.message || err) }).catch(() => {});
      });
      sendResponse({ ok: true, started: true });
      return true;
    }
    case 'WCAG141_STOP_CRAWL': {
      requestStop();
      sendResponse({ ok: true });
      return true;
    }
    case 'WCAG141_CAPTURE_SCREENSHOT': {
      const windowId = sender.tab ? sender.tab.windowId : msg.windowId;
      chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: true, dataUrl });
        }
      });
      return true;
    }
    default:
      return false;
  }
});
