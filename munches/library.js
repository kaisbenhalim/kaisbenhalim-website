"use strict";

window.Library = (() => {
  const imageTypes = ["image/jpeg", "image/png", "image/webp"];
  const verdicts = {been: "Been", return: "Would return", favourite: "Favourite", pass: "Pass"};
  let hooks;
  let dialog;
  let busy = false;
  let importSession = null;
  let viewNumber = 0;
  let fieldNumber = 0;

  function el(tag, text = "", className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function button(text, act, style = "") {
    const control = el("button", text, "lib-button " + style);
    control.type = "button";
    control.addEventListener("click", act);
    return control;
  }

  function externalLink(text, href) {
    const anchor = el("a", text);
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  function makeDialog(title) {
    if (busy) return null;
    if (!dialog) {
      dialog = el("dialog", "", "lib-dialog");
      dialog.setAttribute("aria-labelledby", "lib-title");
      dialog.addEventListener("cancel", event => {
        if (busy) event.preventDefault();
      });
      document.body.append(dialog);
    }
    viewNumber++;
    const top = el("div", "", "lib-dialog-head");
    const heading = el("h2", title);
    heading.id = "lib-title";
    const close = button("Close", () => dialog.close(), "lib-quiet");
    close.setAttribute("aria-label", "Close " + title.toLowerCase());
    top.append(heading, close);
    const body = el("div", "", "lib-dialog-body");
    dialog.replaceChildren(top, body);
    if (!dialog.open) dialog.showModal();
    body.scrollTop = 0;
    return body;
  }

  function setBusy(value) {
    busy = value;
    const close = dialog?.querySelector(".lib-dialog-head button");
    if (close) close.disabled = value;
  }

  function status(text = "") {
    const message = el("p", text, "lib-status");
    message.setAttribute("role", "status");
    message.setAttribute("aria-live", "polite");
    return message;
  }

  function field(caption, control) {
    const label = el("label", "", "lib-field");
    const title = el("span", caption);
    title.id = "lib-field-" + (++fieldNumber);
    control.setAttribute("aria-labelledby", title.id);
    label.append(title, control);
    return label;
  }

  function textInput(tag, placeholder, limit, required = false) {
    const control = el(tag);
    control.placeholder = placeholder;
    control.maxLength = limit;
    control.required = required;
    return control;
  }

  async function post(path, value) {
    let response;
    try {
      const send = window.Munches ? Munches.request : fetch;
      response = window.Munches && value instanceof FormData ? await Munches.uploadCapture(value) : await send("/api/" + path, {
        method: "POST",
        credentials: "same-origin",
        ...(value instanceof FormData ? {body:value} : {headers:{"Content-Type":"application/json"}, body:JSON.stringify(value)})
      });
    } catch {
      throw new Error("Connection interrupted. Reconnect and try again.");
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("Sign in to your private site in another tab, then try again.");
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) {
      throw new Error(typeof result?.error === "string" ? result.error : "The save was not confirmed. Please try again.");
    }
    return result;
  }

  async function refresh() {
    try {
      await hooks.reload();
      return true;
    } catch {
      return false;
    }
  }

  function addSubmit(form, label, action) {
    const submit = el("button", label, "lib-button lib-primary");
    submit.type = "submit";
    const message = status();
    form.append(submit, message);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !form.reportValidity()) return;
      const fields = Array.from(form.elements);
      setBusy(true);
      fields.forEach(control => control.disabled = true);
      message.textContent = "Saving…";
      try {
        await action();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        setBusy(false);
        fields.forEach(control => control.disabled = false);
      }
    });
  }

  function savedView(body, text, secondaryLabel, secondaryAction, synced) {
    const message = status(text);
    const next = el("div", "", "lib-actions");
    next.append(button(secondaryLabel, secondaryAction, "lib-primary"),
      button("Done", () => dialog.close()));
    body.replaceChildren(message, next);
    if (!synced) body.append(el("p", "Your save was confirmed. Reopen the library to refresh the list.", "lib-muted"));
  }

  function openCapture() {
    const body = makeDialog("Capture a recommendation");
    if (!body) return;
    const form = el("form", "", "lib-form");
    const text = textInput("textarea", "Paste a message, place name or map link", 16000);
    text.rows = 5;
    const sender = textInput("input", "Friend, writer or account", 120);
    const id = crypto.randomUUID();
    const image = el("input");
    image.type = "file";
    image.accept = imageTypes.join(",");
    const imageHelp = el("p", "JPEG, PNG or WebP up to 8 MiB. For HEIC photos, use a screenshot or export as JPEG.", "lib-muted");
    form.append(field("Message or link", text), field("Who sent it? (optional)", sender),
      field("Screenshot (optional)", image), imageHelp);
    addSubmit(form, "Save to inbox", async () => {
      const message = text.value.trim(), photo = image.files[0], who = sender.value.trim();
      if (!message && !photo) throw new Error("Add a message, place link or screenshot.");
      let payload = {id, sender:who, text:message};
      if (photo) {
        if (!imageTypes.includes(photo.type)) throw new Error("Choose a JPEG, PNG or WebP screenshot. Export HEIC as JPEG.");
        if (photo.size > 8 * 1024 * 1024) throw new Error("This image exceeds 8 MiB. Choose a smaller screenshot.");
        payload = new FormData();
        payload.append("id", id); payload.append("sender", who); payload.append("text", message);
        payload.append("image", photo);
      }
      await post("captures", payload);
      const synced = await refresh();
      savedView(body, "Saved to your inbox.", "View inbox", openInbox, synced);
    });
    body.append(form);
  }

  function captureImage(url) {
    if (!url) return null;
    if (window.Munches) {
      const src=Munches.photoUrl(url);
      return src ? externalLink("View original screenshot",src) : null;
    }
    let target;
    try { target = new URL(url, location.origin); } catch { return null; }
    return target.origin === location.origin ? externalLink("View original screenshot", target.href) : null;
  }

  function textWithLinks(value) {
    const text = String(value || "");
    const result = el("p", "", "lib-note");
    let index = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
      const href = match[0].replace(/[.,;，。]+$/, "");
      result.append(text.slice(index, match.index), externalLink(href, href));
      index = match.index + href.length;
    }
    result.append(text.slice(index));
    return result;
  }

  function showDate(value) {
    if (!value) return "";
    return String(value).slice(0, 10);
  }

  async function openInbox() {
    const body = makeDialog("Capture inbox");
    if (!body) return;
    const view = viewNumber;
    body.append(status("Loading inbox…"));
    const synced = await refresh();
    if (viewNumber !== view) return;
    const captures = hooks.state()?.captures || [];
    const toolbar = el("div", "", "lib-actions");
    toolbar.append(button("Capture a recommendation", openCapture, "lib-primary"));
    body.replaceChildren(toolbar);
    if (!synced) body.append(status("Couldn’t refresh the inbox. Check your connection and sign-in."), button("Retry", openInbox));
    if (!captures.length && synced) body.append(el("p", "Your saved messages will appear here.", "lib-muted"));
    const ordered = captures.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
    for (const capture of ordered) {
      const item = el("div", "", "lib-record");
      item.append(el("strong", capture.sender || "Sender unknown"),
        el("span", showDate(capture.created), "lib-date"), textWithLinks(capture.text));
      const photo = captureImage(capture.imageUrl);
      if (photo) item.append(photo);
      const filed = (hooks.state()?.filed || []).filter(entry => entry.captureId === capture.id);
      if (filed.length) item.append(el("p", "Filed to " + filed.map(entry => entry.name).join(", "), "lib-muted"));
      item.append(button("File a place", () => filePlace(capture)));
      body.append(item);
    }
  }

  function filePlace(capture) {
    const body = makeDialog("File a place");
    if (!body) return;
    const form = el("form", "", "lib-form");
    const mode = el("select");
    mode.append(new Option("Create a new place", "new"), new Option("Add to an existing place", "existing"));
    const name = textInput("input", "Place name", 180, true);
    const city = textInput("input", "City, if known", 100);
    const search = textInput("input", "Search by name or city", 180);
    const choices = el("select");
    const places = Object.entries(hooks.places?.() || {});
    const showMatches = () => {
      const query = search.value.trim().toLocaleLowerCase();
      const matches = places.filter(([key, p]) => [p.name, p.chinese, p.city || "Shanghai"].join(" ").toLocaleLowerCase().includes(query));
      choices.replaceChildren(new Option(matches.length > 60 ? "Refine search or choose a place" : "Choose a place", ""));
      for (const [key,p] of matches.slice(0,60)) choices.append(new Option(p.name + " · " + (p.city || "Shanghai"), key));
    };
    search.addEventListener("input", showMatches);
    const newFields = el("div", "", "lib-form");
    const matchFields = el("div", "", "lib-form");
    newFields.append(field("Place name", name), field("City (optional)", city));
    matchFields.append(field("Find an existing place", search), field("Add recommendation to", choices));
    const switchMode = () => {
      const existing = mode.value === "existing";
      newFields.hidden = existing; matchFields.hidden = !existing;
      name.required = !existing; choices.required = existing;
      if (existing) showMatches();
    };
    mode.onchange = switchMode;
    switchMode();
    const branch = textInput("input", "Branch or street address", 240);
    const order = textInput("textarea", "What did they recommend ordering?", 1600);
    order.rows = 2;
    const raw = el("details", "", "lib-lists");
    raw.append(el("summary", "Original message" + (capture.sender ? " from " + capture.sender : "")), textWithLinks(capture.text));
    const photo = captureImage(capture.imageUrl);
    if (photo) raw.append(photo);
    form.append(field("Destination", mode), newFields, matchFields, field("Branch or address (optional)", branch), field("What to order (optional)", order));
    const id = crypto.randomUUID();
    addSubmit(form, "File recommendation", async () => {
      const existing = mode.value === "existing", key = choices.value;
      const place = existing && hooks.places()[key];
      if (existing && !place) throw new Error("Choose an existing place.");
      if (!existing && !name.value.trim()) throw new Error("Enter the place name.");
      await post("file", {id, captureId:capture.id, ...(existing ? {key} : {}),
        name:place ? place.name : name.value.trim(), city:place ? (place.city || "Shanghai") : city.value.trim(),
        branch:branch.value.trim(), order:order.value.trim()});
      const synced = await refresh();
      savedView(body, "Recommendation filed.", "File another place from this message", () => filePlace(capture), synced);
    });
    body.append(raw, form);
  }

  function localDate() {
    const date = new Date();
    const pad = n => String(n).padStart(2, "0");
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  function visitsFor(key) {
    const all = hooks.state()?.visits || [];
    return all.filter(visit => !key || visit.key === key).sort((a,b) => b.date.localeCompare(a.date) || String(b.created || "").localeCompare(String(a.created || "")));
  }

  function showVisits(container, key, place, initialBranch) {
    const bar = el("section", "", "lib-place-visits");
    const visits = visitsFor(key);
    const first = visits[0];
    if (first) {
      const line = el("div", "", "lib-last-visit");
      line.append(el("strong", verdicts[first.verdict] || "Been"), " · " + first.date + (first.branch ? " · " + first.branch : ""));
      bar.append(line);
    }
    const actions = el("div", "", "lib-actions");
    actions.append(button("Log visit", () => visitForm(key, place, initialBranch), "lib-primary"));
    if (visits.length) actions.append(button("Past visits (" + visits.length + ")", () => openVisits(key)));
    bar.append(actions);
    container.append(bar);
  }

  function visitForm(key, place, initialBranch) {
    const body = makeDialog("Log a visit");
    if (!body) return;
    const form = el("form", "", "lib-form");
    const branch = el("select");
    branch.append(new Option("Branch unspecified", ""));
    for (const name of Object.keys(place.branches || {})) branch.append(new Option(name, name));
    if (initialBranch && place.branches?.[initialBranch]) branch.value = initialBranch;
    const date = el("input");
    date.type = "date";
    date.value = localDate();
    date.max = date.value;
    date.required = true;
    const verdict = el("select");
    for (const [key, name] of Object.entries(verdicts)) verdict.append(new Option(name, key));
    const note = textInput("textarea", "What did you order or want to remember?", 4000);
    note.rows = 3;
    const id = crypto.randomUUID();
    form.append(field("Visit date", date));
    if (Object.keys(place.branches || {}).length) form.append(field("Branch", branch));
    form.append(field("Verdict", verdict), field("Visit note (optional)", note));
    addSubmit(form, "Save visit", async () => {
      await post("visits", {id, key, branch: branch.value, date: date.value, verdict: verdict.value, note: note.value.trim()});
      const synced = await refresh();
      if (synced) hooks.afterVisit?.();
      savedView(body, "Visit saved.", "Visit history", () => openVisits(key), synced);
    });
    body.append(el("p", place.name, "lib-place-name"), form);
  }

  async function openVisits(key = null) {
    const body = makeDialog("Visit history");
    if (!body) return;
    const view = viewNumber;
    body.append(status("Loading visits…"));
    const synced = await refresh();
    if (viewNumber !== view) return;
    const visits = visitsFor(key);
    body.replaceChildren();
    if (!synced) body.append(status("Couldn’t refresh your visits. Check your connection and sign-in."), button("Retry", () => openVisits(key)));
    if (!visits.length && synced) body.append(el("p", "Open a place and choose Log visit to record your first visit.", "lib-muted"));
    for (const visit of visits) {
      const item = el("div", "", "lib-record");
      item.append(el("strong", hooks.placeName(visit.key) || visit.key), el("span", visit.date, "lib-date"),
        el("p", [verdicts[visit.verdict] || "Been", visit.branch].filter(Boolean).join(" · ")));
      if (visit.note) item.append(textWithLinks(visit.note));
      const feedback = status();
      const remove = button("Remove visit", async () => {
        if (busy || !window.confirm("Remove this visit from your history?")) return;
        setBusy(true);
        remove.disabled = true;
        try {
          await post("visits/remove", {id:visit.id});
          const updated = await refresh();
          if (updated) hooks.afterVisit?.();
          item.replaceChildren(status(updated ? "Visit removed." : "Visit removed. Reopen your history to refresh."));
        } catch (error) {
          feedback.textContent = error.message;
        } finally {
          remove.disabled = false;
          setBusy(false);
        }
      }, "lib-quiet");
      item.append(remove, feedback);
      body.append(item);
    }
  }

  function importSummary(body, session) {
    const rows = session.rows;
    const existing = new Set((hooks.state()?.places || []).map(place => place.identity));
    const withPin = rows.filter(row => Number.isFinite(row.lat) && Number.isFinite(row.lng)).length;
    const alreadySaved = rows.filter(row => existing.has(row.identity)).length;
    const counts = new Map();
    for (const row of rows) {
      for (const name of new Set(row.lists || [])) counts.set(name, (counts.get(name) || 0) + 1);
    }
    body.append(el("h3", rows.length + (rows.length === 1 ? " place" : " places") + " across " + counts.size + (counts.size === 1 ? " list" : " lists")),
      el("p", withPin + " with coordinates · " + (rows.length - withPin) + " without a pin · " + alreadySaved + " previously imported", "lib-muted"));
    if (counts.size) {
      const detail = el("details", "", "lib-lists");
      detail.append(el("summary", "List names and counts"));
      const list = el("ul");
      for (const [name, n] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
        list.append(el("li", name + " · " + n));
      }
      detail.append(list);
      body.append(detail);
    }
    const stats = session.report?.counts;
    if (stats) {
      const details = [];
      if (stats.duplicates) details.push(stats.duplicates + " repeated entries combined");
      if (stats.ignored) details.push(stats.ignored + " unrelated or empty rows skipped");
      if (stats.corrupt) details.push(stats.corrupt + " unreadable files");
      if (stats.unsupported) details.push(stats.unsupported + " unsupported files");
      if (details.length) body.append(el("p", details.join(" · "), "lib-muted"));
    }
    const warnings = session.report?.warnings || [];
    if (warnings.length) {
      const details = el("details", "", "lib-lists");
      details.open = true;
      details.append(el("summary", "Import notes (" + warnings.length + ")"));
      const list = el("ul");
      for (const warning of warnings) list.append(el("li", typeof warning === "string" ? warning : warning.message || "Unrecognised export entry"));
      details.append(list);
      body.append(details);
    }
  }

  function openImport() {
    const body = makeDialog("Import Google Maps lists");
    if (!body) return;
    const session = importSession;
    const steps = el("p", "", "lib-instructions");
    steps.append("In ", externalLink("Google Takeout", "https://takeout.google.com/"), ", choose Deselect all, then select Saved and Maps (your places). Choose Export once and ZIP. Select all ZIP parts together below.");
    const input = el("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".zip,application/zip,application/x-zip-compressed";
    const picker = field(session ? "Choose a different export" : "Choose ZIP files", input);
    const fileStatus = status();
    input.addEventListener("change", async () => {
      const files = Array.from(input.files || []);
      if (!files.length) return;
      setBusy(true); input.disabled = true;
      const previewButton = body.querySelector(".lib-import-submit");
      if (previewButton) previewButton.disabled = true;
      fileStatus.textContent = "Reading " + files.length + (files.length === 1 ? " ZIP file…" : " ZIP files…");
      let next;
      try {
        const parsed = await window.Takeout.parse(files);
        if (!Array.isArray(parsed.rows)) throw new Error("Couldn’t read this export.");
        next = {rows:parsed.rows, report:parsed.report, cursor:0, files:files.map(f => f.name)};
      } catch (error) {
        fileStatus.textContent = "Couldn’t read this selection. " + (error.message || "Try the ZIP files from Takeout.");
      } finally {
        setBusy(false); input.disabled = false; input.value = "";
        if (previewButton) previewButton.disabled = false;
      }
      if (next) { importSession = next; openImport(); }
    });
    body.append(steps, picker, fileStatus);
    if (!session) return;
    body.append(el("p", session.files.join(" · "), "lib-muted lib-wrap"));
    importSummary(body, session);
    if (!session.rows.length) return;
    const total = session.rows.length;
    if (session.cursor === total) {
      body.append(status("Finished. " + total + " places processed."));
      return;
    }
    const message = status(session.cursor ? session.cursor + " of " + total + " places processed." : "");
    const progress = el("progress", "", "lib-progress");
    progress.max = total;
    progress.value = session.cursor;
    progress.setAttribute("aria-label", "Import progress");
    progress.hidden = !session.cursor;
    let pauseRequested = false;
    const pause = button("Pause after this batch", () => { pauseRequested = true; pause.disabled = true; });
    pause.hidden = true;
    const start = button(session.cursor ? "Resume import" : "Import " + total + (total===1?" place":" places"), async () => {
      if (busy) return;
      setBusy(true);
      start.disabled = true; input.disabled = true; pause.hidden = false; pause.disabled = false;
      pauseRequested = false; progress.hidden = false;
      try {
        while (session.cursor < total && !pauseRequested) {
          const batch = session.rows.slice(session.cursor, session.cursor + 30);
          message.textContent = "Saving places " + (session.cursor + 1) + "–" + (session.cursor + batch.length) + " of " + total + "…";
          await post("import", {rows:batch});
          session.cursor += batch.length;
          progress.value = session.cursor;
        }
        const synced = await refresh();
        const done = session.cursor === total;
        message.textContent = (done ? "Finished. " : "Paused. ") + session.cursor + " of " + total + " places processed." +
          (done && !synced ? " Reopen the map to refresh your places." : "");
        start.hidden = done;
      } catch (error) {
        message.textContent = session.cursor + " of " + total + " confirmed. " + error.message;
        if (session.cursor) await refresh();
      } finally {
        setBusy(false); input.disabled = false; start.disabled = false;
        start.textContent = "Resume import"; pause.hidden = true;
      }
    }, "lib-primary lib-import-submit");
    const actions = el("div", "", "lib-actions");
    actions.append(start, pause);
    body.append(actions, progress, message);
  }

  return {
    init(options) { hooks = options; },
    openCapture, openImport, openInbox, showVisits, openVisits
  };
})();
