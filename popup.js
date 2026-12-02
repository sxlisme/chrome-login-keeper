const elements = {
  form: document.querySelector("#settingsForm"),
  enabled: document.querySelector("#enabled"),
  urls: document.querySelector("#urls"),
  typeDaily: document.querySelector("#typeDaily"),
  typeInterval: document.querySelector("#typeInterval"),
  dailyFields: document.querySelector("#dailyFields"),
  intervalFields: document.querySelector("#intervalFields"),
  dailyTime: document.querySelector("#dailyTime"),
  intervalValue: document.querySelector("#intervalValue"),
  intervalUnit: document.querySelector("#intervalUnit"),
  randomMinMinutes: document.querySelector("#randomMinMinutes"),
  randomMaxMinutes: document.querySelector("#randomMaxMinutes"),
  closeAfterSeconds: document.querySelector("#closeAfterSeconds"),
  statusDot: document.querySelector("#statusDot"),
  statusTitle: document.querySelector("#statusTitle"),
  nextRunText: document.querySelector("#nextRunText"),
  countdownText: document.querySelector("#countdownText"),
  lastRunText: document.querySelector("#lastRunText"),
  message: document.querySelector("#message"),
  logsButton: document.querySelector("#logsButton"),
  testButton: document.querySelector("#testButton"),
  saveButton: document.querySelector("#saveButton")
};

let currentState = {};

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

function formatDateTime(timestamp) {
  if (!timestamp) return "等待安排";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(new Date(timestamp));
}

function formatCountdown(timestamp) {
  const remaining = Number(timestamp) - Date.now();
  if (!timestamp) return "--";
  if (remaining <= 0) return "即将执行";

  let seconds = Math.ceil(remaining / 1000);
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  seconds %= 60;

  return `${days ? `${days}d` : ""}${days || hours ? `${hours}h` : ""}${days || hours || minutes ? `${minutes}min` : ""}${seconds}s`;
}

function parseUrls() {
  return [...new Set(
    elements.urls.value
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean)
  )];
}

function getFormSettings() {
  return {
    enabled: elements.enabled.checked,
    urls: parseUrls(),
    scheduleType: elements.typeDaily.checked ? "daily" : "interval",
    dailyTime: elements.dailyTime.value,
    intervalValue: Number(elements.intervalValue.value),
    intervalUnit: elements.intervalUnit.value,
    randomMinMinutes: Number(elements.randomMinMinutes.value),
    randomMaxMinutes: Number(elements.randomMaxMinutes.value),
    closeAfterSeconds: Number(elements.closeAfterSeconds.value)
  };
}

function updateScheduleFields() {
  const isDaily = elements.typeDaily.checked;
  elements.dailyFields.hidden = !isDaily;
  elements.intervalFields.hidden = isDaily;
}

function showMessage(text, type) {
  elements.message.textContent = text;
  elements.message.className = `message visible ${type}`;
}

function clearMessage() {
  elements.message.textContent = "";
  elements.message.className = "message";
}

function updateStatus(settings, state = currentState) {
  const active = settings.enabled && settings.urls.length > 0;
  elements.statusDot.classList.toggle("active", active);

  if (!active) {
    elements.statusTitle.textContent = "定时任务已暂停";
    elements.nextRunText.textContent = "下次执行：未安排";
    elements.countdownText.textContent = "剩余：--";
  } else {
    elements.statusTitle.textContent = "定时任务运行中";
    const randomText = Number.isFinite(state.nextRandomMinutes)
      ? `（本次延迟 ${state.nextRandomMinutes} 分钟）`
      : "";
    elements.nextRunText.textContent = `下次执行：${formatDateTime(state.nextRunAt)}${randomText}`;
    elements.countdownText.textContent = `剩余：${formatCountdown(state.nextRunAt)}`;
  }

  if (!state.lastRunAt) {
    elements.lastRunText.textContent = "上次执行：尚未执行";
    return;
  }

  const sourceText = state.lastRunSource === "test" ? "（手动测试）" : "";
  const statusText = state.lastRunStatus === "error"
    ? "（失败）"
    : state.lastRunStatus === "partial"
      ? "（部分失败）"
      : sourceText;
  elements.lastRunText.textContent = `上次执行：${formatDateTime(state.lastRunAt)}${statusText}`;
}

function fillForm(settings) {
  elements.enabled.checked = settings.enabled;
  elements.urls.value = settings.urls.join("\n");
  elements.typeDaily.checked = settings.scheduleType === "daily";
  elements.typeInterval.checked = settings.scheduleType === "interval";
  elements.dailyTime.value = settings.dailyTime;
  elements.intervalValue.value = settings.intervalValue;
  elements.intervalUnit.value = settings.intervalUnit;
  elements.randomMinMinutes.value = settings.randomMinMinutes;
  elements.randomMaxMinutes.value = settings.randomMaxMinutes;
  elements.closeAfterSeconds.value = settings.closeAfterSeconds;
  updateScheduleFields();
  updateStatus(settings);
}

async function loadState() {
  const response = await sendMessage({ type: "GET_STATE" });
  if (!response?.ok) {
    throw new Error(response?.error || "无法读取设置");
  }
  currentState = response;
  fillForm(response.settings);
}

elements.typeDaily.addEventListener("change", updateScheduleFields);
elements.typeInterval.addEventListener("change", updateScheduleFields);

elements.enabled.addEventListener("change", () => {
  updateStatus(getFormSettings(), currentState);
});

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage();

  elements.randomMaxMinutes.setCustomValidity("");
  if (Number(elements.randomMaxMinutes.value) < Number(elements.randomMinMinutes.value)) {
    elements.randomMaxMinutes.setCustomValidity("最大值不能小于最小值");
  }

  if (!elements.form.reportValidity()) return;
  elements.saveButton.disabled = true;

  try {
    const settings = getFormSettings();
    const response = await sendMessage({ type: "SAVE_SETTINGS", settings });
    if (!response?.ok) throw new Error(response?.error || "保存失败");

    currentState.nextRunAt = response.next?.when || null;
    currentState.nextRandomMinutes = response.next?.randomMinutes ?? null;
    updateStatus(settings, currentState);
    showMessage(settings.enabled ? "设置已保存，定时任务已启动。" : "设置已保存，定时任务已暂停。", "success");
  } catch (error) {
    showMessage(error instanceof Error ? error.message : String(error), "error");
  } finally {
    elements.saveButton.disabled = false;
  }
});

elements.testButton.addEventListener("click", async () => {
  clearMessage();
  elements.testButton.disabled = true;

  try {
    const response = await sendMessage({
      type: "TEST_OPEN",
      urls: parseUrls(),
      closeAfterSeconds: Number(elements.closeAfterSeconds.value)
    });
    if (!response?.ok) throw new Error(response?.error || "测试失败");
    currentState.lastRunAt = Date.now();
    currentState.lastRunSource = "test";
    currentState.lastRunStatus = "success";
    updateStatus(getFormSettings(), currentState);
    const failedText = response.failedCount ? `，${response.failedCount} 个打开失败` : "";
    showMessage(`${response.openedCount} 个测试页面已在后台打开${failedText}，加载后将自动关闭。`, "success");
  } catch (error) {
    showMessage(error instanceof Error ? error.message : String(error), "error");
  } finally {
    elements.testButton.disabled = false;
  }
});

elements.logsButton.addEventListener("click", async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("logs.html") });
  window.close();
});

elements.randomMinMinutes.addEventListener("input", () => {
  elements.randomMaxMinutes.setCustomValidity("");
});

elements.randomMaxMinutes.addEventListener("input", () => {
  elements.randomMaxMinutes.setCustomValidity("");
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  for (const [key, change] of Object.entries(changes)) {
    currentState[key] = change.newValue;
  }
  updateStatus(getFormSettings(), currentState);
});

setInterval(() => {
  updateStatus(getFormSettings(), currentState);
}, 1000);

loadState().catch((error) => {
  showMessage(error instanceof Error ? error.message : String(error), "error");
});
