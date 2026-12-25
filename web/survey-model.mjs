// The survey reader's logic that does not touch the page: labels for questions, the browser-local
// tags and notes, saved subsets, backups, and the CSV export. survey.mjs draws the page with it, and
// the Node tests import it directly.

// A response is one respondent's answer to one question.
export const annotationKey = (rid, qid) => JSON.stringify([rid, qid]);

// A question as one line: its variable, section, and wording, with the middle of long wording left out.
export function questionLabel(q) {
  const wording = q.wording.replace(/\s+/g, " ");
  // Triplet questions often differ only in the horizon at the end.
  const label =
    wording.length > 210
      ? wording.slice(0, 140) + "… " + wording.slice(-65)
      : wording;
  return (
    q.variable +
    " · " +
    q.section +
    " · " +
    label +
    (q.occurrence > 1 ? " · occurrence " + q.occurrence : "")
  );
}

// The tags and notes for a response, or empty ones.
export function annotationOf(annotations, record) {
  return (
    annotations[record.id] || {
      bookmark: false,
      tags: [],
      note: "",
    }
  );
}

// The responses that pass the review filters: bookmarked only, and a tag that contains some text.
export function reviewedRecords(records, annotations, { bookmarked, tag }) {
  tag = tag.trim().toLowerCase();
  return records.filter(
    (r) =>
      (!bookmarked || annotationOf(annotations, r).bookmark) &&
      (!tag ||
        annotationOf(annotations, r).tags.some((t) => t.toLowerCase().includes(tag))),
  );
}

// Comma-separated tags, trimmed, without blanks or repeats.
export function parseTags(text) {
  return [
    ...new Set(
      text
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
}

// The saved notebook with this tab's unsaved edits on top. A null subset is one this tab deleted.
export function mergeSaved(saved, pendingAnnotations, pendingCohorts) {
  const mergedAnnotations = { ...saved.annotations };
  const mergedCohorts = { ...saved.cohorts };
  for (const [key, patch] of Object.entries(pendingAnnotations)) {
    mergedAnnotations[key] = { bookmark: false, tags: [], note: "", ...mergedAnnotations[key], ...patch };
  }
  for (const [name, value] of Object.entries(pendingCohorts)) {
    if (value === null) delete mergedCohorts[name];
    else Object.defineProperty(mergedCohorts, name, { value, enumerable: true, configurable: true, writable: true });
  }
  return { annotations: mergedAnnotations, cohorts: mergedCohorts };
}

// The questions a saved subset selects. Subsets saved before several could be chosen name one.
export const savedQuestions = (saved) => saved.questions ?? (saved.question ? [saved.question] : []);

// The query that asks the server for the responses a search and its conditions select.
export function searchParams({ q, sample, completion, filters }, questions) {
  const params = new URLSearchParams({
    q,
    sample,
    completion,
    filters: JSON.stringify(filters),
  });
  for (const question of questions) params.append("question", question);
  return params;
}

// The conditions a structured question can be filtered by.
export function conditionOps(kind) {
  return kind === "number"
    ? [
        ["gte", "At least"],
        ["lte", "At most"],
        ["eq", "Equals"],
        ["present", "Has an answer"],
        ["missing", "Missing answer"],
      ]
    : [
        ["eq", "Equals"],
        ["present", "Has an answer"],
        ["missing", "Missing answer"],
      ];
}

// A CSV cell. A value a spreadsheet would read as a formula starts with a quote mark.
export function csvCell(value) {
  let s = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

// The responses shown, with their questions and this browser's tags and notes, as CSV.
export function responsesCsv(records, questions, annotations) {
  const rows = [
    [
      "respondent_id",
      "question_id",
      "question",
      "context",
      "original_answer",
      "retained_row",
      "finished",
      "bookmark",
      "tags",
      "note",
    ],
  ];
  for (const r of records) {
    const q = questions.get(r.question_id),
      a = annotationOf(annotations, r);
    rows.push([
      r.respondent_id,
      r.question_id,
      q.wording,
      q.context || "",
      r.text,
      r.retained,
      r.finished,
      a.bookmark,
      a.tags.join("; "),
      a.note,
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

// Throws unless data is a backup of this dataset's tags and notes for the questions it has.
export function checkBackup(data, datasetId, questions) {
  if (
    data.schema !== "loupe.annotations.v1" ||
    data.dataset_id !== datasetId ||
    !data.annotations ||
    typeof data.annotations !== "object" ||
    Array.isArray(data.annotations)
  )
    throw Error("Choose an annotation backup for this dataset.");
  for (const [key, a] of Object.entries(data.annotations)) {
    const ids = JSON.parse(key);
    if (
      !Array.isArray(ids) ||
      ids.length !== 2 ||
      ids.some((id) => typeof id !== "string") ||
      !questions.has(ids[1]) ||
      !a ||
      typeof a.bookmark !== "boolean" ||
      typeof a.note !== "string" ||
      !Array.isArray(a.tags) ||
      a.tags.some((t) => typeof t !== "string")
    )
      throw Error("Invalid annotation backup");
  }
}

// Whether a saved subset has the shape the page writes, with conditions on structured questions
// and free-response questions that this dataset has.
export function validCohort(saved, questions) {
  return !(
    !saved ||
    typeof saved !== "object" ||
    !Array.isArray(saved.filters) ||
    saved.filters.some(
      (f) =>
        !f ||
        !questions.has(f.question) ||
        questions.get(f.question).kind === "text" ||
        !["gte", "lte", "eq", "present", "missing"].includes(f.op),
    ) ||
    !["retained", "all", "excluded"].includes(saved.sample) ||
    !["any", "finished", "incomplete"].includes(saved.completion) ||
    typeof saved.q !== "string" ||
    typeof saved.tag !== "string" ||
    (saved.questions !== undefined
      ? !Array.isArray(saved.questions) || saved.questions.some(
          (id) => typeof id !== "string" || questions.get(id)?.kind !== "text",
        )
      : typeof saved.question !== "string" ||
        (saved.question && questions.get(saved.question)?.kind !== "text"))
  );
}
