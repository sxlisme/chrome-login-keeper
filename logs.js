const elements = {
  rows: document.querySelector("#logRows"),
  empty: document.querySelector("#emptyState"),
  count: document.querySelector("#logCount"),
  clearButton: document.querySelector("#clearButton")
};

const sourceLabels = {
  schedule: "定时任务",
  test: "手动测试"
};

const reasonLabels = {
  pending: "等待关闭",
  auto: "自动关闭",
  manual: "用户关闭",
  "load-timeout": "加载超时",
  "open-error": "打开失败"
};

function formatDateTime(timestamp) {
  if (!timestamp) return "--";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(new Date(timestamp));
}

function createCell(text, className) {
  const cell = document.createElement("td");
  cell.textContent = text;
  if (className) cell.className = className;
  return cell;
}

function renderLogs(logs) {
  const sorted = [...logs].sort((a, b) => b.openedAt - a.openedAt);
  elements.rows.replaceChildren();
  elements.count.textContent = `${sorted.length} 条记录`;
  elements.empty.hidden = sorted.length > 0;

  for (const log of sorted) {
    const row = document.createElement("tr");
    row.append(createCell(formatDateTime(log.openedAt), "time"));
    row.append(createCell(formatDateTime(log.closedAt), "time"));
    row.append(createCell(sourceLabels[log.source] || "未知"));

    const resultCell = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `badge ${log.closeReason === "pending" ? "pending" : log.closeReason === "open-error" ? "error" : ""}`;
    badge.textContent = reasonLabels[log.closeReason] || log.closeReason || "未知";
    resultCell.append(badge);
    row.append(resultCell);

    const urlCell = document.createElement("td");
    const link = document.createElement("a");
    link.className = "url-link";
    link.href = log.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = log.url;
    link.title = log.url;
    urlCell.append(link);
    row.append(urlCell);

    elements.rows.append(row);
  }
}

async function loadLogs() {
  const stored = await chrome.storage.local.get("activityLogs");
  renderLogs(Array.isArray(stored.activityLogs) ? stored.activityLogs : []);
}

elements.clearButton.addEventListener("click", async () => {
  if (!confirm("确定要清空全部访问日志吗？")) return;
  await chrome.storage.local.set({ activityLogs: [] });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.activityLogs) {
    renderLogs(Array.isArray(changes.activityLogs.newValue) ? changes.activityLogs.newValue : []);
  }
});

loadLogs();
