// The shapes of the JSON that server.py sends to the reader and breakdown
// pages. Browser modules import them in JSDoc with
// `/** @import {RecordSummary} from './server-data' */`, so `npm run typecheck`
// reports a misspelled field. The browser never loads this file.
//
// A field marked optional is one the server leaves out of some payloads.

// A dataset label as the server stores it: a category name, or a number for a
// collection whose labels are numbers. normalize_label in record_builder.py
// turns other numbers and booleans into text; normalize_benchmark_label keeps
// a benchmark's 0 and 1 as numbers.
export type LabelValue = string | number;

// One label of the open collection and how many records carry it.
export interface LabelCount {
  value: LabelValue;
  // The value's display name: its entry in label_names, or the value as text.
  name: string;
  count: number;
}

// Label definitions from a registry card that was opened with the dataset.
export interface RegistryCard {
  id: string;
  file: string;
  sha256: string;
  // [heading, text] pairs, in the card's order.
  fields: [string, string][];
  // The record fields the card's coverage_axes describe, in its order, with where their values came from.
  axes?: CardAxis[];
}

// One field a dataset card describes. source is metadata, computed, classifier, or manual; every key is optional
// but the name, and other holds the card's other keys as [key, text] pairs.
export interface CardAxis {
  name: string;
  source?: 'metadata' | 'computed' | 'classifier' | 'manual';
  field?: string;
  how?: string;
  map?: string;
  classifier?: string;
  run?: string;
  doubt?: string;
  other?: [string, string][];
}

// An outcome comparison declared by the collection; experiment.py validates it.
export interface ExperimentSpec {
  question: string;
  group_by: string;
  metrics: Record<string, string>;
  finding?: string;
  [key: string]: unknown;
}

// GET /api/meta: the open collection's own metadata, plus what the server adds.
export interface Meta {
  scope?: {name: string | null, whole_total: number, investigation: string | null};
  source: string | null;
  // Reviews, bookmarks, and annotation layers are stored under this.
  revision: string | null;
  title: string;
  source_url: string | null;
  note?: string;
  // The review choices, ending with "uncertain".
  review_labels: string[];
  // Whether the collection marks some records as examples to audit.
  audit_examples?: boolean;
  // Names for numeric labels, keyed by the label as text, such as {"0": "benign"}.
  label_names?: Record<string, string>;
  // The label a monitor should flag, by name.
  positive_label?: string;
  // Set only by the placeholder collection the server shows before a dataset is opened.
  empty?: boolean;
  previous_bookmark_key?: string;
  experiment?: ExperimentSpec;
  registry_card?: RegistryCard;
  // The named splits the registry card lists, each checked against the records (named-splits.mjs describes them).
  named_splits?: import('./named-splits.mjs').NamedSplit[];
  // Where a catalog dataset was read from.
  dataset_location?: string;
  // How many rows a catalog entry's `drop` rule left out.
  dropped?: number;
  update_notice?: string;
  // Set when the server watches the files the collection was read from: how many times it has loaded them.
  files_version?: number;

  // Added by the /api/meta handler to every reply.
  collection_id: string;
  catalog: boolean;
  can_update?: true;
  total: number;
  has_labels: boolean;
  labels: LabelCount[];
  splits: string[];
}

// The assessment a record carries in its own `judge` field, or under one name
// in its `judges` field, after judge_summary in record_builder.py reads it.
export interface JudgeSummary {
  verdict: string | null;
  score: number | null;
  threshold?: number;
}

// A short top-level value of a record, from record_fields in record_builder.py.
// Text too long to group by is listed as null.
export type FieldValue = string | number | boolean | null;

// One record as GET /api/records lists it: the summary from make_record in
// record_builder.py, with what the loaders and pairing add.
export interface RecordSummary {
  id: string;
  source_id: string;
  row_index: number;
  title: string;
  preview: string;
  label: LabelValue | null;
  split: string;
  message_count: number;
  tool_call_count: number;
  example_note: string | null;
  judge: JudgeSummary | null;
  judges?: Record<string, JudgeSummary>;
  fields?: Record<string, FieldValue>;
  // The case this record repeats, from its `case_id` field. Records that share it are repeats of one case.
  case?: string;
  // Records that share a pair_key are two versions of one transcript.
  pair_key?: string;
  // The source ID of the record this one was rewritten from.
  aligned_for?: string;
  // Set on a preference pair: a prompt with two alternative replies.
  preference?: true;
  // Set on a record read from an Inspect evaluation log.
  evaluation?: true;
  // The dataset a record came from, when one collection joins several.
  dataset?: string;
  dataset_title?: string;
  // The other side of a paired trajectory, from trajectory_pairs.py.
  twin_id?: string;
  twin_side?: string;
  twin_position?: number;
}

// A record in a GET /api/records reply, which can add what the query asked for.
export interface ListedRecord extends RecordSummary {
  // Text around the first search match, when the query had search terms.
  snippet?: string | null;
  // Supporting text for field values, by field, when the query had quotes=1.
  quotes?: Record<string, string>;
}

// GET /api/records.
export interface RecordsReply {
  records: ListedRecord[];
  total: number;
  title: string;
}

// A tool call as a message holds it. OpenAI-style calls name the tool under
// `function`; calls converted from content blocks use `name` and `args`.
export interface ToolCall {
  id?: string;
  name?: string;
  args?: unknown;
  type?: string;
  function?: {name?: string; arguments?: unknown} | null;
  [key: string]: unknown;
}

export interface TextPart {
  kind: 'text';
  content: string;
}

// An image from image_part in image_blocks.py: a source to show, or the reason there is none.
export interface ImagePart {
  kind: 'image';
  alt: string;
  src?: string;
  // Set when src is an http(s) URL, which loads only when the reader asks.
  external?: true;
  error?: string;
}

// A piece of a converted message, in order, from content_blocks.py. A call or
// result part's `index` points into the message's tool_calls or tool_results.
export type ContentPart = TextPart | ImagePart | {kind: 'call'; index: number} | {kind: 'result'; index: number};

// A tool result that content_blocks.py moved out of a message's content.
export interface ToolResult {
  role: 'tool';
  tool_call_id: string;
  content: string;
  content_parts: (TextPart | ImagePart)[];
  is_error: boolean;
}

// One message. A record's file can hold any fields; these are the ones Loupe reads.
// content_parts and tool_results appear only in display_messages.
export interface Message {
  role?: string;
  content?: unknown;
  name?: string;
  tool_calls?: ToolCall[] | null;
  tool_call_id?: string;
  content_parts?: ContentPart[];
  tool_results?: ToolResult[];
  [key: string]: unknown;
}

// A preference pair's layout, which pair_info in preferences.py checks: the
// shared prompt's messages, then reply A's, then reply B's.
export interface PreferencePair {
  version: 1;
  prompt_count: number;
  a_count: number;
  preferred: string;
  [key: string]: unknown;
}

// A record as its source file holds it. Only `messages` is required, and the
// server does not check the other fields named here.
export interface Trajectory {
  messages: Message[];
  // Read only when the summary has preference: true, which means pair_info accepted it.
  preference?: PreferencePair;
  // An Inspect sample and its run, read only when the summary has evaluation: true.
  inspect?: {run: Record<string, any>; sample: Record<string, any>};
  // A record's own assessments. A dataset can use these names for anything,
  // so the reader checks each value before using it.
  judge?: any;
  judges?: any;
  // Labeled quotations that a findings brief cites, by key.
  brief_evidence?: Record<string, {label?: unknown; text?: unknown}>;
  [key: string]: unknown;
}

// GET /api/records/<id>: record_payload in record_builder.py.
export interface RecordDetail extends RecordSummary {
  trajectory: Trajectory;
  // The messages as the reader shows them, sent only when they differ from
  // trajectory.messages, as when content blocks were converted.
  display_messages?: Message[];
}

// A judge's assessment of one record, as judgeAssessment in judge-model.mjs reads it
// from a record's `judge` field or a row of a judge results file.
export interface JudgeAssessment {
  // '' when the judge gave only a score.
  verdict: string;
  score: number | null;
  threshold?: number;
  reasoning: string;
  raw_answer?: string;
  scoring_version?: string;
  scored_input?: string;
  // The judge's sampled scores, in order, when it was sampled several times.
  // `score` is then the one their combination gives, and `recorded` is the
  // assessment's own `score`, null when it states none.
  samples?: JudgeSample[];
  recorded?: number | null;
}

// One sampled score of a judge. `score` is null for a sample marked
// `"valid": false` or without a finite score.
export interface JudgeSample {
  score: number | null;
  valid: boolean;
  verdict: string;
  reasoning: string;
  raw_answer?: string;
  // True when the judge's output for this sample was cut off.
  cut_off?: boolean;
}

// One judge's assessments, by record ID.
export type Assessments = Record<string, JudgeAssessment>;

// A judge the reader can show: '' names the records' own `judge` field.
export interface Judge {
  name: string;
  assessments: Assessments;
  // True when the assessments came from a results file the reader loaded.
  file?: boolean;
  // How the judge's sampled scores combine into each score, as combineJudge sets it.
  combine?: string;
  // A name to show in place of the judge's own, as Compare monitors gives one judge under two ways of combining.
  label?: string;
}
