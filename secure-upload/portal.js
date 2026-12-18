"use strict";

const content = document.querySelector("#portal-content");
const uploadForm = document.querySelector("#upload-form-template");
const lockedPage = content.firstElementChild.cloneNode(true);
const lockedTitle = document.title;
let activeSession;
let previewBanner;

function showLoading(status, message) {
  const spinner = document.createElement("span");
  spinner.className = "spinner-border spinner-border-sm me-2";
  spinner.setAttribute("aria-hidden", "true");
  status.replaceChildren(spinner, message);
}

async function openPortal() {
  const url = new URL(location.href);
  const local = ["127.0.0.1", "localhost"].includes(location.hostname);
  const preview = document.querySelector("#local-upload-preview");
  if (url.hash === "#preview" && local && preview) {
    openPreview(preview);
    return;
  }
  if (previewBanner) {
    previewBanner.remove();
    previewBanner = null;
    content.replaceChildren(lockedPage.cloneNode(true));
    document.title = lockedTitle;
  }
  const keys = [...url.searchParams.getAll("key"), ...new URLSearchParams(url.hash.slice(1)).getAll("key")];
  if (!keys.length) return;
  history.replaceState(null, "", url.pathname);
  activeSession?.abort();
  const controller = new AbortController();
  const { signal } = controller;
  activeSession = controller;
  content.replaceChildren(lockedPage.cloneNode(true));
  document.title = lockedTitle;
  if (keys.length !== 1 || !/^[A-Za-z0-9_-]{1,200}$/.test(keys[0])) return;

  const status = document.querySelector("#invitation-status");
  showLoading(status, "Checking your invitation…");
  try {
    const apiOrigin = new URL(content.dataset.apiOrigin);
    const localApi = local && apiOrigin.hostname === location.hostname;
    if (apiOrigin.protocol !== "https:" && !localApi) throw new Error("Invalid upload service.");
    const response = await requestApi(apiOrigin, "/api/session", { method: "POST", body: keys[0], signal });
    if (!response.ok) {
      status.textContent = response.status === 404
        ? "This upload link is invalid or no longer available."
        : "The upload service is temporarily unavailable. Please try again.";
      return;
    }
    const { session, maxFileBytes, confirmationTicket } = await response.json();
    if (signal.aborted) return;
    if (!confirmationTicket) throw new Error("The submission service is unavailable.");
    content.replaceChildren(uploadForm.content.cloneNode(true));
    document.title = "Secure Document Upload - TDWG";
    bindUploadForm((path, options = {}) => requestApi(apiOrigin, path, {
      ...options,
      headers: { ...options.headers, "X-TDWG-Session": session },
      signal,
    }), maxFileBytes, confirmationTicket);
  } catch {
    if (!signal.aborted) status.textContent = "The upload service is temporarily unavailable. Please try again.";
  }
}

function openPreview(preview) {
  activeSession?.abort();
  if (!previewBanner) {
    previewBanner = document.createElement("div");
    previewBanner.className = "development-preview-banner bg-primary-subtle text-primary-emphasis text-center fw-semibold py-2 mb-4";
    previewBanner.textContent = "Development Preview";
    content.parentElement.before(previewBanner);
  }
  content.replaceChildren(uploadForm.content.cloneNode(true));
  content.querySelector(".template-link-text").textContent = "Download sample payment form";
  bindUploadForm(async (path) => {
    if (path === "/api/ticket") return Response.json({ ticket: "preview" });
    if (path === "/api/file") return Response.json({ saved: true });
    if (path === "/api/complete") return Response.json({ confirmationSent: false });
    const bytes = Uint8Array.from(atob(preview.dataset.samplePdf), (char) => char.charCodeAt(0));
    return new Response(bytes, { headers: { "Content-Type": "application/pdf" } });
  }, 5_000_000, "preview", true);
}

function requestApi(origin, path, options = {}) {
  const timeout = AbortSignal.timeout(90_000);
  return fetch(new URL(path, origin), {
    ...options,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
}

function bindUploadForm(request, maxFileBytes, confirmationTicket, preview = false) {
  const form = document.querySelector("#documents");
  const submit = form.querySelector(".submit");
  const status = document.querySelector("#upload-status");
  const contactInputs = ["givenName", "familyName", "email"].map(name => form.elements.namedItem(name));
  const groups = {
    form: {
      files: [],
      input: document.querySelector("#payment-form"),
      list: document.querySelector("#form-files"),
      extensions: /\.(pdf|docx)$/i,
      limit: 1,
    },
    receipts: {
      files: [],
      input: document.querySelector("#receipts"),
      list: document.querySelector("#receipt-files"),
      extensions: /\.(pdf|jpe?g|png)$/i,
      limit: 10,
    },
  };
  let uploading = false;
  let finalizing = false;

  function setStatus(message, isError = false) {
    status.toggleAttribute("data-error", isError);
    status.textContent = message;
  }

  function render() {
    for (const input of contactInputs) input.disabled = uploading || finalizing;
    for (const group of Object.values(groups)) {
      group.input.disabled = uploading || finalizing || (group === groups.form && group.files[0]?.saved);
      group.list.replaceChildren();
      for (const item of group.files) {
        const row = document.createElement("li");
        const name = document.createElement("span");
        name.className = "file-name";
        name.textContent = item.file.name;
        row.append(name);
        if (item.saved || uploading) {
          const state = document.createElement("span");
          state.className = "file-state";
          state.textContent = item.saved ? "Uploaded" : "Pending";
          row.append(state);
        } else {
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "Remove";
          remove.setAttribute("aria-label", `Remove ${item.file.name}`);
          remove.addEventListener("click", () => {
            group.files = group.files.filter((candidate) => candidate !== item);
            setStatus("");
            render();
            group.input.focus();
          });
          row.append(remove);
        }
        group.list.append(row);
      }
    }
    const validContact = contactInputs.every(input => input.value.trim() && input.validity.valid);
    submit.disabled = uploading || !groups.form.files.length || !validContact;
    submit.textContent = uploading ? "Uploading…" : finalizing ? "Complete submission" : "Upload documents";
  }

  for (const input of contactInputs) input.addEventListener("input", render);
  render();

  function addFiles(group, files) {
    if (group.input.disabled || !files.length) return;

    const selected = group === groups.form ? [] : [...group.files];
    const errors = [];
    for (const file of files) {
      if (!group.extensions.test(file.name)) {
        errors.push(`${file.name} has an unsupported file type.`);
        continue;
      }
      if (!file.size || file.size > maxFileBytes) {
        errors.push(`${file.name} must be between 1 byte and 5 MB.`);
        continue;
      }
      if (selected.length === group.limit) {
        errors.push(group === groups.form ? "Attach one payment request form." : "Attach up to 10 receipts.");
        break;
      }
      selected.push({ file, ticket: null, saved: false });
    }
    if (selected.length) group.files = selected;
    setStatus(errors.join(" "), errors.length > 0);
    render();
  }

  for (const region of document.querySelectorAll("[data-zone]")) {
    const group = groups[region.dataset.zone];
    group.input.addEventListener("change", () => {
      addFiles(group, group.input.files);
      group.input.value = "";
    });
    region.addEventListener("dragover", (event) => {
      event.preventDefault();
      region.classList.toggle("dragging", !group.input.disabled);
      event.dataTransfer.dropEffect = group.input.disabled ? "none" : "copy";
    });
    region.addEventListener("dragleave", () => region.classList.remove("dragging"));
    region.addEventListener("drop", (event) => {
      event.preventDefault();
      region.classList.remove("dragging");
      addFiles(group, event.dataTransfer.files);
    });
  }

  async function post(path, headers, body) {
    const response = await request("/api/" + path, {
      method: "POST",
      headers,
      body,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
      throw new Error(result?.message || "The upload service could not confirm this file. Please retry.");
    }
    return result;
  }

  async function uploadFile(item) {
    if (!item.ticket) {
      const result = await post("ticket");
      item.ticket = result.ticket;
    }
    const result = await post("file", {
      "Content-Type": "application/octet-stream",
      "X-TDWG-Ticket": item.ticket,
      "X-TDWG-Filename": encodeURIComponent(item.file.name),
    }, item.file);
    if (!result.saved) throw new Error("The upload service could not confirm this file. Please retry.");
    item.saved = true;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;

    uploading = true;
    status.removeAttribute("data-error");
    render();
    const allFiles = [...groups.form.files, ...groups.receipts.files];
    try {
      for (const [index, item] of allFiles.entries()) {
        if (item.saved) continue;
        showLoading(status, `Uploading file ${index + 1} of ${allFiles.length}…`);
        try {
          await uploadFile(item);
          render();
        } catch (error) {
          const reason = error.name === "TimeoutError" || error instanceof TypeError
            ? "The connection was interrupted. Please retry."
            : error.message;
          setStatus(`${item.file.name} · ${reason}`, true);
          return;
        }
      }
      finalizing = true;
      render();
      showLoading(status, "Completing submission…");
      let result;
      const contact = Object.fromEntries(contactInputs.map(input => [input.name, input.value.trim()]));
      try {
        result = await post("complete", { "Content-Type": "application/json" }, JSON.stringify({
          ...contact,
          confirmationTicket,
          files: allFiles.map(item => item.ticket),
        }));
      } catch (error) {
        const reason = error.name === "TimeoutError" || error instanceof TypeError
          ? "The connection was interrupted. Please retry to complete your submission."
          : error.message;
        setStatus(reason, true);
        return;
      }
      if (form.isConnected) {
        const success = document.querySelector("#upload-success-template");
        content.replaceChildren(success.content.cloneNode(true));
        if (preview) content.querySelector("#success-message").textContent = "Sample submission complete. No files were sent.";
        const confirmation = content.querySelector("#confirmation-message");
        confirmation.hidden = false;
        confirmation.textContent = preview
          ? `A confirmation email would be sent to ${contact.email}.`
          : result.confirmationSent
            ? `A confirmation email has been sent to ${contact.email}.`
            : "We could not confirm that a confirmation email was sent.";
        content.querySelector("#spam-reminder").hidden = !preview && !result.confirmationSent;
        document.title = "Documents submitted - TDWG";
        content.querySelector("#success-title").focus();
      }
    } finally {
      uploading = false;
      if (form.isConnected) render();
    }
  });

  const download = document.querySelector(".template-link");
  const downloadStatus = document.querySelector("#download-status");
  download.addEventListener("click", async () => {
    download.disabled = true;
    downloadStatus.removeAttribute("data-error");
    showLoading(downloadStatus, "Preparing...");
    try {
      const response = await request("/api/payment-request.docx");
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.message || "The payment form is temporarily unavailable.");
      }
      const file = await response.blob();
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = preview ? "TDWG-Sample-Payment-Form.pdf" : "TDWG-Payment-Request-Form.docx";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      downloadStatus.textContent = "";
    } catch (error) {
      downloadStatus.setAttribute("data-error", "");
      downloadStatus.textContent = error instanceof TypeError ? "The payment form is temporarily unavailable." : error.message;
    } finally {
      download.disabled = false;
    }
  });
}

window.addEventListener("hashchange", openPortal);
void openPortal();
