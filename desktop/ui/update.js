const POLL_MILLIS = 500;
const invoke = window.__TAURI__.core.invoke;
const headline = document.getElementById("headline");
const detail = document.getElementById("detail");
const notes = document.getElementById("notes");
const progress = document.getElementById("progress");
const primary = document.getElementById("primary");
const secondary = document.getElementById("secondary");
let pollTimer = null;
let dismissed = false;

function megabytes(bytes) {
  return (bytes / 1048576).toFixed(1);
}

function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
}

function schedulePoll() {
  if (dismissed) return;
  stopPolling();
  pollTimer = setTimeout(poll, POLL_MILLIS);
}

function dismiss() {
  dismissed = true;
  stopPolling();
  void invoke("dismiss_update_notice").catch(() => {});
}

function showButton(button, label, action) {
  button.hidden = !label;
  button.textContent = label || "";
  button.onclick = label ? action : null;
}

function startInstall() {
  stopPolling();
  invoke("install_update").catch((error) => {
    render({ state: "install_failed", reason: error instanceof Error ? error.message : String(error) });
  });
  schedulePoll();
}

function render(status) {
  document.body.classList.toggle("failed", status.state === "install_failed");
  notes.hidden = true;
  progress.hidden = true;
  showButton(primary, null);
  showButton(secondary, null);
  if (status.state === "available") {
    stopPolling();
    headline.textContent = `새 판 ${status.version}이 나왔습니다`;
    detail.textContent = "지금 설치하면 앱이 잠시 닫혔다가 다시 열립니다. 주문 중이면 나중에 설치하세요.";
    notes.hidden = !status.notes;
    notes.textContent = status.notes || "";
    showButton(primary, "지금 설치하고 다시 시작", startInstall);
    showButton(secondary, "나중에", dismiss);
  } else if (status.state === "downloading") {
    headline.textContent = "새 판을 받는 중";
    progress.hidden = false;
    progress.max = status.total || 0;
    progress.value = status.received;
    detail.textContent = status.total ? `${megabytes(status.received)} / ${megabytes(status.total)} MB` : `${megabytes(status.received)} MB`;
    schedulePoll();
  } else if (status.state === "installing") {
    headline.textContent = "새 판을 설치하는 중";
    detail.textContent = "설치가 끝나면 앱이 다시 열립니다.";
    schedulePoll();
  } else if (status.state === "install_failed") {
    stopPolling();
    headline.textContent = "새 판을 설치하지 못했습니다";
    detail.textContent = status.reason;
    showButton(primary, "다시 시도", startInstall);
    showButton(secondary, "닫기", dismiss);
  } else if (status.state === "check_failed") {
    stopPolling();
    headline.textContent = "업데이트를 확인하지 못했습니다";
    detail.textContent = status.reason;
    showButton(secondary, "닫기", dismiss);
  } else if (status.state === "current") {
    stopPolling();
    headline.textContent = "업데이트가 없습니다";
    detail.textContent = "";
    showButton(secondary, "닫기", dismiss);
  }
}

async function poll() {
  if (dismissed) return;
  try {
    const status = await invoke("update_status");
    if (dismissed) return;
    render(status);
  } catch (error) {
    stopPolling();
    document.body.classList.add("failed");
    notes.hidden = true;
    progress.hidden = true;
    headline.textContent = "업데이트 상태를 읽지 못했습니다";
    detail.textContent = error instanceof Error ? error.message : String(error);
    showButton(primary, "다시 시도", () => {
      void poll();
    });
    showButton(secondary, "닫기", dismiss);
  }
}

window.addEventListener("pagehide", stopPolling);
void poll();
