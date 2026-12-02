const SCHEDULE_ALARM = "login-keeper-schedule";
const CLOSE_ALARM_PREFIX = "login-keeper-close-";
const LOAD_TIMEOUT_ALARM_PREFIX = "login-keeper-load-timeout-";
const MAX_LOG_ENTRIES = 300;

const DEFAULT_SETTINGS = {
  enabled: false,
  urls: [],
  scheduleType: "daily",
  dailyTime: "09:00",
  intervalValue: 30,
  intervalUnit: "minutes",
  randomMinMinutes: 1,
  randomMaxMinutes: 10,
  closeAfterSeconds: 20
};

function randomDelayMinutes(settings) {
  const min = settings.randomMinMinutes;
  const max = settings.randomMaxMinutes;
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function isValidHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeUrlList(values) {
  const list = Array.isArray(values) ? values : [];
  return [...new Set(list.map((value) => String(value || "").trim()).filter(Boolean))];
}

function hasValidUrls(settings) {
  return settings.urls.length > 0 && settings.urls.every(isValidHttpUrl);
}

function normalizeSettings(input = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...input };
  const legacyUrls = input.url ? [input.url] : [];
  settings.urls = normalizeUrlList(Array.isArray(input.urls) ? input.urls : legacyUrls);
  settings.enabled = Boolean(settings.enabled);
  settings.scheduleType = ["daily", "interval"].includes(settings.scheduleType)
    ? settings.scheduleType
    : DEFAULT_SETTINGS.scheduleType;
  settings.dailyTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(settings.dailyTime)
    ? settings.dailyTime
    : DEFAULT_SETTINGS.dailyTime;
  settings.intervalValue = Math.min(720, Math.max(1, Number(settings.intervalValue) || 1));
  settings.intervalUnit = ["minutes", "hours"].includes(settings.intervalUnit)
    ? settings.intervalUnit
    : DEFAULT_SETTINGS.intervalUnit;
  settings.randomMinMinutes = Math.min(
    120,
    Math.max(0, Math.floor(Number(settings.randomMinMinutes) || 0))
  );
  settings.randomMaxMinutes = Math.min(
    120,
    Math.max(settings.randomMinMinutes, Math.floor(Number(settings.randomMaxMinutes) || 0))
  );
  settings.closeAfterSeconds = Math.min(
    300,
    Math.max(5, Number(settings.closeAfterSeconds) || DEFAULT_SETTINGS.closeAfterSeconds)
  );
  return settings;
}

async function readSettings() {
  const stored = await chrome.storage.local.get("settings");
  return normalizeSettings(stored.settings);
}

function calculateNextRun(settings, now = new Date(), afterCompletedRun = false) {
  const randomMinutes = randomDelayMinutes(settings);

  if (settings.scheduleType === "daily") {
    const [hours, minutes] = settings.dailyTime.split(":").map(Number);
    const next = new Date(now);
    next.setHours(hours, minutes + randomMinutes, 0, 0);
    if (afterCompletedRun || next.getTime() <= now.getTime()) {
      next.setDate(next.getDate() + 1);
    }
    return { when: next.getTime(), randomMinutes };
  }

  const unitMs = settings.intervalUnit === "hours" ? 60 * 60 * 1000 : 60 * 1000;
  const when = now.getTime() + settings.intervalValue * unitMs + randomMinutes * 60 * 1000;
  return { when, randomMinutes };
}

async function clearSchedule() {
  await chrome.alarms.clear(SCHEDULE_ALARM);
  await chrome.storage.local.set({ nextRunAt: null, nextRandomMinutes: null });
}

async function scheduleNext(settings, afterCompletedRun = false) {
  await chrome.alarms.clear(SCHEDULE_ALARM);

  if (!settings.enabled || !hasValidUrls(settings)) {
    await chrome.storage.local.set({ nextRunAt: null, nextRandomMinutes: null });
    return null;
  }

  const next = calculateNextRun(settings, new Date(), afterCompletedRun);
  await chrome.alarms.create(SCHEDULE_ALARM, { when: next.when });
  await chrome.storage.local.set({
    nextRunAt: next.when,
    nextRandomMinutes: next.randomMinutes
  });
  return next;
}

async function closeTab(tabId, alarmName, closeReason = "auto") {
  try {
    await finishLog(tabId, closeReason);
  } catch {
    // Logging must never prevent the tab from being closed.
  }

  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // The user may already have closed the tab.
  }

  if (alarmName) {
    await chrome.alarms.clear(alarmName);
  }
}

let logWriteQueue = Promise.resolve();

function withLogLock(operation) {
  const result = logWriteQueue.then(operation, operation);
  logWriteQueue = result.catch(() => {});
  return result;
}

async function addOpenLog(tabId, url, source) {
  return withLogLock(async () => {
    const stored = await chrome.storage.local.get(["activityLogs", "openSessions"]);
    const logs = Array.isArray(stored.activityLogs) ? stored.activityLogs : [];
    const openSessions = stored.openSessions && typeof stored.openSessions === "object"
      ? stored.openSessions
      : {};
    const openedAt = Date.now();
    const id = `${openedAt}-${tabId}`;

    logs.unshift({
      id,
      tabId,
      url,
      source,
      openedAt,
      closedAt: null,
      closeReason: "pending"
    });
    openSessions[String(tabId)] = id;

    await chrome.storage.local.set({
      activityLogs: logs.slice(0, MAX_LOG_ENTRIES),
      openSessions
    });
  });
}

async function finishLog(tabId, closeReason) {
  return withLogLock(async () => {
    const stored = await chrome.storage.local.get(["activityLogs", "openSessions"]);
    const logs = Array.isArray(stored.activityLogs) ? stored.activityLogs : [];
    const openSessions = stored.openSessions && typeof stored.openSessions === "object"
      ? stored.openSessions
      : {};
    const sessionKey = String(tabId);
    const logId = openSessions[sessionKey];
    if (!logId) return;

    const entry = logs.find((item) => item.id === logId);
    if (entry && !entry.closedAt) {
      entry.closedAt = Date.now();
      entry.closeReason = closeReason;
    }
    delete openSessions[sessionKey];
    await chrome.storage.local.set({ activityLogs: logs, openSessions });
  });
}

async function startCloseCountdown(tabId, closeAfterSeconds, loadTimeoutAlarmName) {
  await chrome.alarms.clear(loadTimeoutAlarmName);
  const closeAlarmName = `${CLOSE_ALARM_PREFIX}${tabId}`;
  const closeAt = Date.now() + closeAfterSeconds * 1000;
  await chrome.alarms.create(closeAlarmName, { when: closeAt });

  // This closes accurately while the worker is awake; the alarm is the fallback.
  setTimeout(() => closeTab(tabId, closeAlarmName), closeAfterSeconds * 1000);
}

async function openTemporaryTab(url, closeAfterSeconds, source) {
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  if (!tab.id) {
    throw new Error("无法创建后台标签页");
  }

  const loadTimeoutAlarmName = `${LOAD_TIMEOUT_ALARM_PREFIX}${tab.id}-${closeAfterSeconds}`;
  const loadTimeoutAt = Date.now() + Math.max(60, closeAfterSeconds + 30) * 1000;
  await chrome.alarms.create(loadTimeoutAlarmName, { when: loadTimeoutAt });
  try {
    await addOpenLog(tab.id, url, source);
  } catch {
    // Logging must never prevent the target page from opening.
  }

  try {
    await chrome.tabs.update(tab.id, { url });
  } catch (error) {
    await closeTab(tab.id, loadTimeoutAlarmName, "open-error");
    throw error;
  }
  return tab.id;
}

async function executeScheduledRun() {
  const settings = await readSettings();
  if (!settings.enabled || !hasValidUrls(settings)) {
    await clearSchedule();
    return;
  }

  try {
    const results = await Promise.allSettled(
      settings.urls.map((url) => openTemporaryTab(url, settings.closeAfterSeconds, "schedule"))
    );
    const failed = results.filter((result) => result.status === "rejected");
    await chrome.storage.local.set({
      lastRunAt: Date.now(),
      lastRunSource: "schedule",
      lastRunStatus: failed.length === 0 ? "success" : failed.length === results.length ? "error" : "partial",
      lastRunError: failed.length ? `${failed.length} 个网页打开失败` : null
    });
  } catch (error) {
    await chrome.storage.local.set({
      lastRunAt: Date.now(),
      lastRunSource: "schedule",
      lastRunStatus: "error",
      lastRunError: error instanceof Error ? error.message : String(error)
    });
  } finally {
    await scheduleNext(settings, true);
  }
}

async function ensureSchedule() {
  const settings = await readSettings();
  if (!settings.enabled || !hasValidUrls(settings)) {
    await clearSchedule();
    return;
  }

  const existing = await chrome.alarms.get(SCHEDULE_ALARM);
  if (!existing) {
    await scheduleNext(settings);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureSchedule();
});

chrome.runtime.onStartup.addListener(() => {
  ensureSchedule();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SCHEDULE_ALARM) {
    executeScheduledRun();
    return;
  }

  if (alarm.name.startsWith(CLOSE_ALARM_PREFIX)) {
    const tabId = Number(alarm.name.slice(CLOSE_ALARM_PREFIX.length));
    if (Number.isInteger(tabId)) {
      closeTab(tabId, alarm.name);
    }
    return;
  }

  if (alarm.name.startsWith(LOAD_TIMEOUT_ALARM_PREFIX)) {
    const [tabIdText] = alarm.name.slice(LOAD_TIMEOUT_ALARM_PREFIX.length).split("-");
    const tabId = Number(tabIdText);
    if (Number.isInteger(tabId)) {
      closeTab(tabId, alarm.name, "load-timeout");
    }
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== "complete") return;

  const alarms = await chrome.alarms.getAll();
  const prefix = `${LOAD_TIMEOUT_ALARM_PREFIX}${tabId}-`;
  const loadTimeoutAlarm = alarms.find((alarm) => alarm.name.startsWith(prefix));
  if (!loadTimeoutAlarm) return;

  const closeAfterSeconds = Number(loadTimeoutAlarm.name.slice(prefix.length));
  if (!Number.isFinite(closeAfterSeconds)) return;
  await startCloseCountdown(tabId, closeAfterSeconds, loadTimeoutAlarm.name);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  finishLog(tabId, "manual").catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === "SAVE_SETTINGS") {
      const randomMin = Number(message.settings?.randomMinMinutes);
      const randomMax = Number(message.settings?.randomMaxMinutes);
      if (Number.isFinite(randomMin) && Number.isFinite(randomMax) && randomMax < randomMin) {
        throw new Error("随机延迟的最大值不能小于最小值");
      }
      const settings = normalizeSettings(message.settings);
      if (settings.enabled && !hasValidUrls(settings)) {
        throw new Error("请至少填写一个有效网址，且每行都需以 http:// 或 https:// 开头");
      }
      await chrome.storage.local.set({ settings });
      const next = settings.enabled ? await scheduleNext(settings) : await clearSchedule();
      return { ok: true, next };
    }

    if (message?.type === "TEST_OPEN") {
      const urls = normalizeUrlList(message.urls || (message.url ? [message.url] : []));
      const closeAfterSeconds = Math.min(300, Math.max(5, Number(message.closeAfterSeconds) || 20));
      if (!urls.length || !urls.every(isValidHttpUrl)) {
        throw new Error("请至少填写一个有效网址，且每行都需以 http:// 或 https:// 开头");
      }
      const results = await Promise.allSettled(
        urls.map((url) => openTemporaryTab(url, closeAfterSeconds, "test"))
      );
      const openedCount = results.filter((result) => result.status === "fulfilled").length;
      const failedCount = results.length - openedCount;
      await chrome.storage.local.set({
        lastRunAt: Date.now(),
        lastRunSource: "test",
        lastRunStatus: failedCount === 0 ? "success" : openedCount === 0 ? "error" : "partial",
        lastRunError: failedCount ? `${failedCount} 个网页打开失败` : null
      });
      if (!openedCount) throw new Error("所有测试网页均打开失败");
      return { ok: true, openedCount, failedCount };
    }

    if (message?.type === "GET_STATE") {
      const state = await chrome.storage.local.get([
        "settings",
        "nextRunAt",
        "nextRandomMinutes",
        "lastRunAt",
        "lastRunSource",
        "lastRunStatus",
        "lastRunError"
      ]);
      return { ok: true, ...state, settings: normalizeSettings(state.settings) };
    }

    throw new Error("未知操作");
  })()
    .then(sendResponse)
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    });

  return true;
});
