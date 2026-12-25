import {
  annotationKey,
  annotationOf,
  checkBackup,
  conditionOps,
  mergeSaved,
  parseTags,
  questionLabel,
  responsesCsv,
  reviewedRecords,
  savedQuestions,
  searchParams,
  validCohort,
} from "./survey-model.mjs";

// Elements are typed as any, because this code's bugs are rarely about which kind of element it has.
const $ = /** @type {(id: string) => any} */ ((id) => document.getElementById(id)),
  state = {
    meta: null,
    questions: new Map(),
    records: [],
    visible: [],
    filters: [],
    page: 0,
    pageSize: 40,
    selected: null,
    respondent: null,
    request: 0,
    detailRequest: 0,
    linkRequest: 0,
    mode: "question",
    annotations: {},
    cohorts: {},
    pending: false,
    storageWarning: "",
  };
let pendingAnnotations = {}, pendingCohorts = {};
// Resolves to whether the latest save reached browser storage.
/** @type {Promise<boolean | void>} */
let saveQueue = Promise.resolve();
function error(message = "") {
  $("error").textContent = [message, state.storageWarning].filter(Boolean).join(" ");
}
async function api(path) {
  const response = await fetch(path),
    body = await response.json();
  if (!response.ok)
    throw Object.assign(Error(body.error || "Unable to load survey"), {
      status: response.status,
    });
  return body;
}
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function option(select, value, text) {
  const node = el("option", "", text);
  node.value = value;
  select.append(node);
}
function highlighted(node, text, matches = []) {
  let from = 0;
  for (const [start, end] of matches) {
    node.append(
      document.createTextNode(text.slice(from, start)),
      el("mark", "", text.slice(start, end)),
    );
    from = end;
  }
  node.append(document.createTextNode(text.slice(from)));
}
function annotation(record) {
  return annotationOf(state.annotations, record);
}
function reconcileNotebook() {
  const saved = JSON.parse(localStorage.getItem("loupe-survey:" + state.meta.id) || "{}");
  const merged = mergeSaved(saved, pendingAnnotations, pendingCohorts);
  state.annotations = merged.annotations;
  state.cohorts = merged.cohorts;
}
function persist({ annotations = {}, cohorts = {} } = {}) {
  // Re-read before every write so stale tabs only replace fields they edit.
  // For the same field or subset name, the last successful save wins.
  for (const [key, patch] of Object.entries(annotations)) {
    pendingAnnotations[key] = { ...pendingAnnotations[key], ...patch };
  }
  pendingCohorts = { ...pendingCohorts, ...cohorts };
  saveQueue = saveQueue.then(async () => {
    try {
      if (!navigator.locks) {
        state.storageWarning = "This browser cannot coordinate saves across tabs. Changes remain in this session; use Back up tags & notes to save them.";
        error();
        return false;
      }
      return await navigator.locks.request("loupe-survey:" + state.meta.id, () => {
        reconcileNotebook();
        localStorage.setItem(
          "loupe-survey:" + state.meta.id,
          JSON.stringify({ annotations: state.annotations, cohorts: state.cohorts }),
        );
        pendingAnnotations = {};
        pendingCohorts = {};
        state.storageWarning = "";
        error();
        renderCohorts();
        return true;
      });
    } catch {
      state.storageWarning = "Browser storage is unavailable or full. Changes remain in this session; use Back up tags & notes to save them.";
      error();
      return false;
    }
  });
  return saveQueue;
}
function currentFilters() {
  return {
    q: $("search").value,
    questions: selectedQuestions(),
    sample: $("sample").value,
    completion: $("completion").value,
    bookmarked: $("bookmarked").checked,
    tag: $("tag-filter").value,
    filters: structuredClone(state.filters),
  };
}
function applyFilters(saved) {
  $("search").value = saved.q || "";
  const questions = savedQuestions(saved);
  for (const input of $("question").querySelectorAll("input"))
    input.checked = questions.includes(input.value);
  renderQuestionSummary();
  $("sample").value = saved.sample || "retained";
  $("completion").value = saved.completion || "any";
  $("bookmarked").checked = !!saved.bookmarked;
  $("tag-filter").value = saved.tag || "";
  state.filters = structuredClone(saved.filters || []);
  renderFilters();
  return refresh();
}
function queryParams() {
  return searchParams(
    {
      q: $("search").value,
      sample: $("sample").value,
      completion: $("completion").value,
      filters: state.filters,
    },
    selectedQuestions(),
  );
}
function selectedQuestions() {
  return [...$("question").querySelectorAll("input:checked")].map((input) => input.value);
}
function renderQuestionSummary() {
  const questions = selectedQuestions();
  $("question-summary-text").textContent = questions.length === 0
    ? "All free-response questions"
    : questions.length === 1
      ? questionLabel(state.questions.get(questions[0]))
      : questions.length + " questions selected";
}
async function refresh() {
  state.linkRequest++;
  const token = ++state.request;
  state.pending = true;
  $("result-status").textContent = "Searching…";
  $("export-data").disabled = true;
  try {
    const data = await api("/api/survey/responses?" + queryParams());
    if (token !== state.request) return;
    error();
    state.records = data.records;
    state.page = 0;
    $("cohort-count").textContent =
      data.cohort_respondents.toLocaleString();
    $("text-count").textContent = data.text_respondents.toLocaleString();
    state.pending = false;
    const previousSelection = state.selected;
    updateVisible();
    if (state.selected && state.selected === previousSelection)
      selectRecord(state.records.find((r) => r.id === state.selected.id) || state.selected);
    renderDetail();
  } catch (e) {
    if (token === state.request) {
      state.pending = false;
      state.records = [];
      state.selected = null;
      state.respondent = null;
      state.detailRequest++;
      $("cohort-count").textContent = "—";
      $("text-count").textContent = "—";
      updateVisible();
      $("detail").replaceChildren(
        el("div", "empty", "Fix the filter to browse responses."),
      );
      $("result-status").textContent = "Unable to search";
      error(e.message);
    }
  }
}
function updateVisible({ preserveSelection = false } = {}) {
  state.visible = reviewedRecords(state.records, state.annotations, {
    bookmarked: $("bookmarked").checked,
    tag: $("tag-filter").value,
  });
  $("people-count").textContent = new Set(
    state.visible.map((r) => r.respondent_id),
  ).size.toLocaleString();
  $("response-count").textContent = state.visible.length.toLocaleString();
  $("export-data").disabled = state.pending || !state.visible.length;
  renderList();
  if (
    state.selected &&
    !preserveSelection &&
    !state.visible.some((r) => r.id === state.selected.id)
  ) {
    state.selected = null;
    state.respondent = null;
    state.detailRequest++;
    $("detail").replaceChildren(
      el("div", "empty", "Choose a matching response."),
    );
  }
  if (!state.selected && state.visible.length)
    selectRecord(state.visible[0]);
  if (!state.visible.length && !state.selected)
    $("detail").replaceChildren(
      el(
        "div",
        "empty",
        "No responses match these conditions. Try another question or broaden the subset.",
      ),
    );
}
function renderList() {
  const pages = Math.max(
    1,
    Math.ceil(state.visible.length / state.pageSize),
  );
  state.page = Math.min(Math.max(0, state.page), pages - 1);
  $("records").replaceChildren();
  for (const r of state.visible.slice(
    state.page * state.pageSize,
    (state.page + 1) * state.pageSize,
  )) {
    const b = el(
      "button",
      "record" + (state.selected?.id === r.id ? " active" : ""),
    );
    const q = state.questions.get(r.question_id);
    b.append(
      el(
        "div",
        "question",
        q.section +
          " · " +
          q.variable +
          (q.occurrence > 1 ? " · occurrence " + q.occurrence : ""),
      ),
    );
    const preview = el("div", "preview");
    highlighted(preview, r.text, r.matches);
    b.append(
      preview,
      el(
        "small",
        "",
        (annotation(r).bookmark ? "★ · " : "") +
          "Respondent " +
          r.respondent_id.slice(0, 8) +
          (annotation(r).tags.length
            ? " · " + annotation(r).tags.join(", ")
            : ""),
      ),
    );
    b.onclick = () => selectRecord(r);
    $("records").append(b);
  }
  if (!state.visible.length)
    $("records").append(el("div", "empty", "No matching responses."));
  $("result-status").textContent =
    state.visible.length.toLocaleString() + " responses";
  $("pages").textContent = state.page + 1 + " / " + pages;
  $("prev-page").disabled = state.page === 0;
  $("next-page").disabled = state.page >= pages - 1;
}
async function selectRecord(record, updateHash = true) {
  state.linkRequest++;
  state.selected = record;
  const token = ++state.detailRequest;
  state.respondent = null;
  state.page = Math.max(
    0,
    Math.floor(
      state.visible.findIndex((r) => r.id === record.id) / state.pageSize,
    ),
  );
  renderList();
  $("detail").replaceChildren(el("div", "empty", "Loading respondent…"));
  if (updateHash)
    history.replaceState(null, "", recordHash(record));
  try {
    const r = await api(
      "/api/survey/respondents/" +
        encodeURIComponent(record.respondent_id) +
        "?" + new URLSearchParams({ q: $("search").value }),
    );
    if (token !== state.detailRequest) return;
    state.respondent = r;
    renderDetail();
  } catch (e) {
    if (token === state.detailRequest) error(e.message);
  }
}
function button(text, fn, selected = false) {
  const b = el("button", selected ? "selected" : "", text);
  b.onclick = fn;
  return b;
}
function answerCard(q, text, isPrimary = false) {
  const box = el("section");
  box.append(el(isPrimary ? "h2" : "h3", "", q.wording));
  if (q.context)
    box.append(
      el("div", "context-question", "Question context: " + q.context),
    );
  box.append(
    el(
      "div",
      "source",
      q.section +
        " · " +
        q.variable +
        " · original column " +
        q.raw_variable +
        " (occurrence " +
        q.occurrence +
        ")",
    ),
  );
  const a = el("div", "answer");
  highlighted(a, text, state.respondent?.matches?.[q.id]);
  box.append(a);
  return box;
}
function renderDetail() {
  const r = state.respondent,
    selected = state.selected;
  if (!r || !selected) return;
  const detail = $("detail");
  detail.replaceChildren();
  const bar = el("div", "toolbar");
  bar.append(
    button(
      "This response",
      () => {
        state.mode = "question";
        renderDetail();
      },
      state.mode === "question",
    ),
    button(
      "All respondent answers",
      () => {
        state.mode = "respondent";
        renderDetail();
      },
      state.mode === "respondent",
    ),
    button(
      annotation(selected).bookmark ? "★ Bookmarked" : "☆ Bookmark",
      () => {
        const a = {
          ...annotation(selected),
          bookmark: !annotation(selected).bookmark,
        };
        state.annotations[selected.id] = a;
        persist({ annotations: { [selected.id]: { bookmark: a.bookmark } } });
        updateVisible({ preserveSelection: true });
        renderDetail();
      },
    ),
  );
  bar.append(
    button("Copy link", async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        error(
          "Response link copied. It opens in an installation with this dataset.",
        );
      } catch {
        error(
          "Copy the current browser address to share this local response link.",
        );
      }
    }),
  );
  detail.append(
    bar,
    el(
      "p",
      "source",
      "Respondent " +
        r.id +
        " · CSV record " +
        r.source_row +
        " · " +
        (r.retained ? "Retained row" : "Outside retained set") +
        " · " +
        (r.finished ? "Finished" : "Incomplete"),
    ),
  );
  const q = state.questions.get(selected.question_id);
  detail.append(answerCard(q, selected.text, true));
  const annotations = el("div", "annotation");
  annotations.append(
    el("label", "", "Tags for this response (comma separated)"),
  );
  const tags = el("input");
  tags.setAttribute("aria-label", "Tags for this response");
  tags.value = annotation(selected).tags.join(", ");
  annotations.append(tags, el("label", "", "Research notes"));
  const note = el("textarea");
  note.setAttribute("aria-label", "Research notes");
  note.value = annotation(selected).note;
  annotations.append(
    note,
    el(
      "div",
      "hint",
      "Saved in this browser. Tags describe your review; they are not survey answers.",
    ),
  );
  function save(field) {
    state.annotations[selected.id] = {
      ...annotation(selected),
      tags: parseTags(tags.value),
      note: note.value,
    };
    persist({ annotations: { [selected.id]: { [field]: state.annotations[selected.id][field] } } });
    renderList();
  }
  tags.oninput = () => save("tags");
  note.oninput = () => save("note");
  tags.onchange = () => updateVisible({ preserveSelection: true });
  detail.append(annotations);
  if (state.mode === "respondent") {
    detail.append(el("h3", "section-title", "Other free responses"));
    for (const [qid, text] of Object.entries(r.answers)) {
      const other = state.questions.get(qid);
      if (other.kind !== "text" || qid === selected.question_id) continue;
      const box = answerCard(other, text);
      box.append(
        button("Read and tag this response", () =>
          selectRecord({
            id: annotationKey(r.id, qid),
            respondent_id: r.id,
            question_id: qid,
            text,
            retained: r.retained,
            finished: r.finished,
          }),
        ),
      );
      detail.append(box);
    }
    detail.append(
      el("h3", "section-title", "Structured answers · original entries"),
    );
    for (const [qid, text] of Object.entries(r.answers)) {
      const other = state.questions.get(qid);
      if (other.kind === "text") continue;
      const item = el("details", "structured");
      item.append(
        el("summary", "", other.wording + " — " + text),
        el("div", "source", other.variable + " · original entry"),
      );
      detail.append(item);
    }
  } else {
    detail.append(
      el(
        "p",
        "hint",
        "Open “All respondent answers” to see the structured answers and other explanations from this respondent.",
      ),
    );
  }
}
function renderFilters() {
  $("filters").replaceChildren();
  state.filters.forEach((f, index) => {
    const box = el("div", "filter"),
      field = el("select");
    field.setAttribute(
      "aria-label",
      "Structured question " + (index + 1),
    );
    for (const q of state.meta.questions.filter((q) => q.kind !== "text"))
      option(field, q.id, questionLabel(q));
    field.value = f.question;
    const q = state.questions.get(f.question);
    const row = el("div", "pair"),
      op = el("select");
    op.setAttribute("aria-label", "Condition " + (index + 1));
    for (const [value, label] of conditionOps(q.kind)) option(op, value, label);
    op.value = f.op;
    row.append(
      op,
      button("×", () => {
        state.filters.splice(index, 1);
        renderFilters();
        refresh();
      }),
    );
    box.append(field, row);
    if (!["present", "missing"].includes(f.op)) {
      const value = el(q.kind === "category" ? "select" : "input");
      value.setAttribute("aria-label", "Value " + (index + 1));
      if (q.kind === "category") {
        option(value, "", "Choose an answer…");
        for (const answer of q.options || [])
          option(value, answer, answer);
      } else {
        value.type = "text";
        value.placeholder = "Original numeric entry";
      }
      value.value = f.value || "";
      value.onchange = () => {
        f.value = value.value;
        refresh();
      };
      box.append(value);
    }
    field.onchange = () => {
      f.question = field.value;
      f.op = "present";
      f.value = "";
      renderFilters();
      refresh();
    };
    op.onchange = () => {
      f.op = op.value;
      renderFilters();
      refresh();
    };
    $("filters").append(box);
  });
}
function renderCohorts() {
  const prior = $("cohort-list").value;
  $("cohort-list").replaceChildren();
  option($("cohort-list"), "", "Load a saved subset…");
  for (const name of Object.keys(state.cohorts).sort())
    option($("cohort-list"), name, name);
  $("cohort-list").value = prior;
}
function download(name, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = el("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function reconcileForExport() {
  try {
    reconcileNotebook();
  } catch {
    state.storageWarning = "Unable to read browser storage. This export includes only this session's known annotations and subsets; other tabs may have additional saved work.";
    error();
  }
}
$("export-data").onclick = () => {
  reconcileForExport();
  updateVisible({ preserveSelection: true });
  download(
    state.meta.id + "-responses.csv",
    responsesCsv(state.visible, state.questions, state.annotations),
    "text/csv;charset=utf-8",
  );
};
$("export-notes").onclick = () => {
  reconcileForExport();
  download(
    state.meta.id + "-annotations.json",
    JSON.stringify(
      {
        schema: "loupe.annotations.v1",
        dataset_id: state.meta.id,
        source: state.meta.source,
        annotations: state.annotations,
        cohorts: state.cohorts,
        active_subset: currentFilters(),
      },
      null,
      2,
    ),
    "application/json",
  );
};
$("import-notes").onclick = () => $("notes-file").click();
$("notes-file").onchange = async (event) => {
  try {
    const file = event.target.files[0];
    if (!file) return;
    const data = JSON.parse(await file.text());
    checkBackup(data, state.meta.id, state.questions);
    await validateCohorts(data.cohorts || {});
    state.annotations = { ...state.annotations, ...data.annotations };
    state.cohorts = { ...state.cohorts, ...data.cohorts };
    const persisted = await persist({ annotations: data.annotations, cohorts: data.cohorts || {} });
    renderCohorts();
    updateVisible();
    renderDetail();
    if (persisted) error(
      "Backup restored. Entries in the backup replace entries with the same response or subset name.",
    );
  } catch (e) {
    error(e.message);
  } finally {
    event.target.value = "";
  }
};
async function validateCohorts(cohorts) {
  if (!cohorts || typeof cohorts !== "object" || Array.isArray(cohorts))
    throw Error("Invalid saved subsets");
  for (const saved of Object.values(cohorts)) {
    if (!validCohort(saved, state.questions)) throw Error("Invalid saved subset");
    await api("/api/survey/validate?" + searchParams(saved, savedQuestions(saved)));
  }
}
$("add-filter").onclick = () => {
  const q =
    state.meta.questions.find((q) => q.kind === "number") ||
    state.meta.questions.find((q) => q.kind !== "text");
  if (q) {
    state.filters.push({ question: q.id, op: "present", value: "" });
    renderFilters();
    refresh();
  }
};
$("save-cohort").onclick = async () => {
  const name = $("cohort-name").value.trim();
  if (!name) return error("Give the subset a name.");
  state.cohorts = { ...state.cohorts, [name]: currentFilters() };
  const persisted = await persist({ cohorts: { [name]: state.cohorts[name] } });
  renderCohorts();
  $("cohort-list").value = name;
  if (persisted) error();
};
// A subset saved before the survey lost a structured question still loads, without its conditions on that question.
$("cohort-list").onchange = async () => {
  const name = $("cohort-list").value, saved = state.cohorts[name];
  if (!saved) return;
  const structured = (f) => state.questions.has(f?.question) && state.questions.get(f.question).kind !== "text";
  const filters = saved.filters || [], dropped = filters.filter((f) => !structured(f));
  await applyFilters({ ...saved, filters: filters.filter(structured) });
  if (dropped.length)
    error(
      "The saved subset " + JSON.stringify(name) + " has a condition on " +
        dropped.map((f) => JSON.stringify(String(f?.question))).join(", ") +
        (dropped.length > 1 ? ", which are not structured questions in this survey, so those conditions were dropped."
          : ", which is not a structured question in this survey, so that condition was dropped."),
    );
};
$("delete-cohort").onclick = () => {
  const name = $("cohort-list").value;
  if (Object.hasOwn(state.cohorts, name)) {
    delete state.cohorts[name];
    persist({ cohorts: { [name]: null } });
    renderCohorts();
  }
};
let timer;
$("search").oninput = () => {
  clearTimeout(timer);
  state.request++;
  state.linkRequest++;
  state.pending = true;
  $("export-data").disabled = true;
  timer = setTimeout(refresh, 200);
};
for (const id of ["sample", "completion"])
  $(id).onchange = () => refresh();
$("question").onchange = () => {
  renderQuestionSummary();
  refresh();
};
$("all-questions").onclick = () => {
  for (const input of $("question").querySelectorAll("input")) input.checked = false;
  renderQuestionSummary();
  refresh();
};
$("question-picker").onkeydown = (event) => {
  if (event.key === "Escape") {
    $("question-picker").open = false;
    $("question-summary").focus();
  }
};
$("bookmarked").onchange = () => {
  state.page = 0;
  updateVisible();
};
$("tag-filter").oninput = () => {
  state.page = 0;
  updateVisible();
};
$("reset").onclick = () => {
  clearTimeout(timer);
  applyFilters({});
};
$("prev-page").onclick = () => {
  state.page--;
  renderList();
};
$("next-page").onclick = () => {
  state.page++;
  renderList();
};
$("shuffle").onclick = () => {
  if (state.visible.length)
    selectRecord(
      state.visible[Math.floor(Math.random() * state.visible.length)],
    );
};
// The address of a record's response link.
function recordHash(record) {
  return "#" + new URLSearchParams({ respondent: record.respondent_id, question: record.question_id });
}
// A link that opens no response keeps the highlighted record open, and puts its link back in the address.
function linkFailed(message) {
  error(message);
  if (state.selected) history.replaceState(null, "", recordHash(state.selected));
}
async function openHash() {
  const token = ++state.linkRequest;
  const hash = new URLSearchParams(location.hash.slice(1)),
    rid = hash.get("respondent"),
    qid = hash.get("question");
  if (!rid || !qid) return;
  const q = state.questions.get(qid);
  if (!q || q.kind !== "text")
    return linkFailed(
      "This response link references an unknown free-response question.",
    );
  try {
    const r = await api(
      "/api/survey/respondents/" + encodeURIComponent(rid),
    );
    if (token !== state.linkRequest) return;
    if (!Object.hasOwn(r.answers, qid))
      throw Error("This respondent did not answer the linked question");
    const record = {
      id: annotationKey(rid, qid),
      respondent_id: rid,
      question_id: qid,
      text: r.answers[qid],
      retained: r.retained,
      finished: r.finished,
    };
    await selectRecord(record, false);
  } catch (e) {
    if (token === state.linkRequest)
      linkFailed(e.status === 404 ? "No respondent " + JSON.stringify(rid) + " is in this survey." : e.message);
  }
}
window.addEventListener("hashchange", openHash);
(async () => {
  try {
    state.meta = await api("/api/survey/meta");
    state.questions = new Map(state.meta.questions.map((q) => [q.id, q]));
    $("title").textContent = state.meta.title || "Survey explorer";
    $("description").textContent =
      state.meta.description ||
      "Local survey exploration. Counts refer to rows and observed answers, not population prevalence.";
    document.title = "Loupe · " + $("title").textContent;
    for (const q of state.meta.questions.filter((q) => q.kind === "text")) {
      const label = el("label", "check"), input = el("input");
      input.type = "checkbox";
      input.value = q.id;
      label.append(input, el("span", "", questionLabel(q)));
      $("question").append(label);
    }
    try {
      const saved = JSON.parse(
        localStorage.getItem("loupe-survey:" + state.meta.id) || "{}",
      );
      state.annotations = saved.annotations || {};
      state.cohorts = saved.cohorts || {};
    } catch {
      error(
        "Unable to read browser annotations. Restore a backup if needed.",
      );
    }
    renderCohorts();
    const initialHash = location.hash;
    await refresh();
    if (initialHash) {
      history.replaceState(null, "", initialHash);
      await openHash();
    }
  } catch (e) {
    error(e.message);
    $("result-status").textContent = "Unable to load collection";
  }
})();

