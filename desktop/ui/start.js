const POLL_MILLIS = 250;
const CONNECTION_FAILED_MESSAGE = "서버에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.";
const invoke = window.__TAURI__.core.invoke;
const headline = document.getElementById("headline");
const detail = document.getElementById("detail");
const retry = document.getElementById("retry");
let pollTimer = null;

function showConnecting() {
  document.body.classList.remove("failed");
  headline.textContent = "서버에 연결하는 중";
  detail.textContent = "잠시만 기다려 주세요.";
  retry.hidden = true;
}

function showFailure(message) {
  clearTimeout(pollTimer);
  pollTimer = null;
  document.body.classList.add("failed");
  headline.textContent = "서버에 연결할 수 없습니다";
  detail.textContent = message;
  retry.hidden = false;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, POLL_MILLIS);
}

async function poll() {
  try {
    const status = await invoke("connection_status");
    if (status.state === "failed") {
      showFailure(status.message);
      return;
    }
    if (status.state === "connected") {
      return;
    }
    showConnecting();
    schedulePoll();
  } catch {
    showFailure(CONNECTION_FAILED_MESSAGE);
  }
}

retry.addEventListener("click", () => {
  clearTimeout(pollTimer);
  pollTimer = null;
  showConnecting();
  invoke("retry_connection")
    .then(() => schedulePoll())
    .catch(() => showFailure(CONNECTION_FAILED_MESSAGE));
});

void poll();
