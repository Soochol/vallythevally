(() => {
  const FALLBACK = "준비 중";
  const REQUIRED_KEYS = ["operatorName", "privacyOfficer", "contactEmail"];

  function readText(record, key) {
    const raw = record[key];
    return typeof raw === "string" ? raw.trim() : "";
  }

  function applyFields(record) {
    const nodes = document.querySelectorAll("[data-legal-field]");
    for (const node of nodes) {
      const key = node.getAttribute("data-legal-field");
      if (!key) continue;
      const value = readText(record, key);
      if (value) {
        node.textContent = value;
        node.removeAttribute("data-empty");
        if (key === "contactEmail" && node.tagName === "A") {
          node.setAttribute("href", `mailto:${value}`);
        }
      } else {
        node.textContent = FALLBACK;
        node.setAttribute("data-empty", "true");
        if (node.tagName === "A") {
          node.removeAttribute("href");
        }
      }
    }
    const pending = document.querySelectorAll("[data-legal-pending]");
    const ready = REQUIRED_KEYS.every((key) => readText(record, key).length > 0);
    for (const notice of pending) {
      notice.hidden = ready;
    }
  }

  fetch("/legal-operator.json", { headers: { Accept: "application/json" } })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (data && typeof data === "object" && !Array.isArray(data)) {
        applyFields(data);
      }
    })
    .catch(() => {});
})();
