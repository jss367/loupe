"""A findings brief: a Markdown summary of the open collection. Its citations are resolved to the
collection's records, and each quotation is looked up in the records its passage cites.
Standard library only."""
import hashlib
import html
import json
import re
from typing import NamedTuple, cast
from unicodedata import decimal
from urllib.parse import quote as url_quote

LIMIT = 1024 ** 2  # Characters. A brief is prose, so anything larger is some other file.
SHOWN = 200  # Characters of a citation or quotation repeated in a problem.

CITATION = re.compile(r"\[\[([^\[\]\n]+)\]\]")
CODE_SPAN = re.compile(r"(`+)(.+?)\1", re.S)
INLINE = re.compile(
    r"(?P<ticks>`+)(?P<code>.+?)(?P=ticks)"
    r"|\[\[(?P<cite>[^\[\]\n]+)\]\]"
    r"|\[(?P<label>[^\[\]\n]+)\]\((?P<url>https?://[^\s()]+)\)"
    r"|\*\*(?P<strong>(?=\S).+?(?<=\S))\*\*"
    r"|(?<![\w*])\*(?P<em>(?=[^\s*]).+?(?<=[^\s*]))\*(?![\w*])"
    r"|(?<!\w)_(?P<under>(?=[^\s_]).+?(?<=[^\s_]))_(?!\w)"
    r"|“(?P<curly>[^“”]+)”"
    r"|\"(?P<straight>[^\"]+)\"", re.S)
FENCE = re.compile(r"^\s*(```|~~~)")
HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
ITEM = re.compile(r"^(\s*)([-*+]|\d+[.)])\s+(.*)$")
RULE = re.compile(r"^\s*([-*_])(\s*\1){2,}\s*$")
ROW = re.compile(r"^\s*\|.*\|\s*$")
DIVIDER = re.compile(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")
ELLIPSIS = re.compile(r"\.{3,}|…")
# A transcript and a model that quotes it differ in quotation marks, dashes, and spacing.
MARKS = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-"})


def plain(text):
    """Text as it is compared: straight quotation marks, hyphens for dashes, and single spaces."""
    return re.sub(r"\s+", " ", text.translate(MARKS)).strip()


def strings(value, out):
    """Every string inside a value. Tool arguments are often JSON written as a string, so a string
    that parses as an object or a list is also read for the strings inside it."""
    if isinstance(value, str):
        out.append(value)
        if value[:1] in ("{", "["):
            try:
                strings(json.loads(value), out)
            except (ValueError, RecursionError):
                pass
    elif isinstance(value, dict):
        for inner in value.values():
            strings(inner, out)
    elif isinstance(value, list):
        for inner in value:
            strings(inner, out)
    return out


def holds(quotation, texts):
    """Whether the texts hold a quotation word for word. An ellipsis splits it into pieces,
    and every piece must be in one of the texts."""
    pieces = [piece.strip() for piece in ELLIPSIS.split(plain(quotation)) if piece.strip()]
    return bool(pieces) and all(any(piece in text for text in texts) for piece in pieces)


def shown(text):
    text = " ".join(text.split())
    return text if len(text) <= SHOWN else text[:SHOWN - 1] + "…"


BINDING_FIELDS = ("loupe_revision", "loupe_sha256")


def dataset_binding(records, revision):
    """Fingerprint the citations and evidence available in this exact collection."""
    digest = hashlib.sha256(b"loupe.brief.collection.v1\0")
    for ident in sorted(records):
        record = records[ident]
        evidence = [ident, record["summary"], record["trajectory"], record["display_messages"],
                    [part["segments"] for part in record["messages"]]]
        digest.update(json.dumps(evidence, sort_keys=True, separators=(",", ":")).encode("ascii"))
        digest.update(b"\n")
    return dict(zip(BINDING_FIELDS, (revision, digest.hexdigest())))


def front_end(lines):
    """Index of a complete front matter block's closing marker, or None."""
    # Some editors start a file with a byte order mark, which is not part of the marker.
    if lines and lines[0].removeprefix("\ufeff").strip() == "---":
        return next((index for index in range(1, len(lines)) if lines[index].strip() == "---"), None)
    return None


def declared_binding(text):
    lines = text.splitlines()
    end = front_end(lines)
    values = {}
    for line in lines[1:end] if end else ():
        key, separator, value = line.partition(":")
        if separator and key.strip() in BINDING_FIELDS:
            key = key.strip()
            # Duplicate declarations are invalid, even when their values match.
            values[key] = None if key in values else value.strip()
    return values


def bind(text, binding):
    """Add a binding to an unbound brief, preserving its existing front matter."""
    if declared_binding(text):
        return text
    newline = "\r\n" if "\r\n" in text else "\n"
    header = "".join(f"{key}: {binding[key]}{newline}" for key in BINDING_FIELDS)
    lines = text.splitlines(keepends=True)
    if front_end(lines) is not None:
        return lines[0] + header + "".join(lines[1:])
    mark = "\ufeff" if text.startswith("\ufeff") else ""
    return f"{mark}---{newline}{header}---{newline}{newline}{text.removeprefix(mark)}"


class Citation(NamedTuple):
    record: str
    message: int | None = None
    evidence: str | None = None


class Brief:
    """One check of a brief against a collection: the page it renders to and the problems found."""

    def __init__(self, records):
        self.records = records
        self.sources: dict[str, list[str]] = {}
        for ident, record in records.items():
            self.sources.setdefault(str(record["summary"].get("source_id")), []).append(ident)
        self.texts = {}
        self.out, self.problems = [], []
        self.title = None
        self.citations = self.resolved = self.quotations = self.found = 0
        self.block = 0
        self.line = 1

    # Records

    def lookup(self, name):
        """A record's Loupe ID from that ID, or from a source ID that one record has. Else None and why not."""
        if name in self.records:
            return name, None
        matches = self.sources.get(name, [])
        if len(matches) == 1:
            return matches[0], None
        if matches:
            return None, f"{len(matches)} records have the source ID {name}. Use a Loupe ID, such as {matches[0]}."
        return None, f"No record has the ID {name}."

    def resolve(self, target):
        """Resolve a record, message, or named piece of evidence."""
        target = target.strip()
        ident, problem = self.lookup(target)
        if ident:
            return Citation(ident), None
        numbered = re.fullmatch(r"(.+)/m(\d+)", target)
        record_name, separator, key = target.rpartition("/evidence/")
        # A message of an existing record keeps its meaning even if its ID contains /evidence/.
        if numbered:
            ident, problem = self.lookup(numbered[1].strip())
        if not numbered or not ident:
            if not separator:
                return None, problem
            ident, problem = self.lookup(record_name)
            if not ident:
                return None, problem
            sources = self.records[ident]["trajectory"].get("brief_evidence")
            entry = sources.get(key) if isinstance(sources, dict) else None
            if (not key or not isinstance(entry, dict) or not isinstance(entry.get("label"), str)
                    or not entry["label"].strip() or not isinstance(entry.get("text"), str)):
                return None, f"{ident} has no citable evidence named {shown(key)}."
            return Citation(ident, evidence=key), None
        digits = numbered[2]
        count = len(self.records[ident]["display_messages"])
        max_digits = len(str(count))
        # A nonzero digit before this suffix puts the number outside the message range.
        if any(decimal(digit) for digit in digits[:-max_digits]):
            return None, f"{ident} has no message {shown(digits)}."
        number = int(digits[-max_digits:])
        if not 1 <= number <= count:
            return None, f"{ident} has {count} message{'' if count == 1 else 's'}, so it has no message {number}."
        return Citation(ident, message=number - 1), None

    def text_of(self, cited):
        """Collect only the text in the cited record, message, or named evidence entry."""
        if cited not in self.texts:
            ident, message, evidence = cited
            record = self.records[ident]
            parts = record.get("messages") or []
            if evidence is not None:
                found = [record["trajectory"]["brief_evidence"][evidence]["text"]]
            elif message is None:
                found = strings([record["trajectory"], record["display_messages"]], [])
                found += [segment for part in parts for segment in part.get("segments", [])]
            else:
                found = strings(record["display_messages"][message], [])
                found += parts[message].get("segments", []) if message < len(parts) else []
            self.texts[cited] = {plain(text) for text in found} - {""}
        return self.texts[cited]

    @staticmethod
    def named(cited):
        ident, message, evidence = cited
        if evidence is not None:
            return f"{ident}, evidence {evidence}"
        return ident if message is None else f"{ident}, message {message + 1}"

    # Checks

    def problem(self, kind, text, message):
        self.problems.append({"kind": kind, "text": shown(text), "message": message,
                              "anchor": f"b{self.block}", "line": self.line})

    def cite(self, target):
        self.citations += 1
        cited, problem = self.resolve(target)
        if cited:
            self.resolved += 1
        else:
            self.problem("citation", f"[[{target}]]", problem)
        return cited, problem

    def quotation(self, raw, cited, unresolved):
        """The state of one quotation, 'found', 'missing', or 'unchecked', and a sentence about it."""
        self.quotations += 1
        text = CITATION.sub("", raw)
        if not cited:
            why = ("The citations in this passage do not resolve, so the quotation was not checked." if unresolved
                   else "This passage cites no record to check the quotation against.")
            self.problem("quotation", text, why)
            return "unchecked", why
        for target in cited:
            if holds(text, self.text_of(target)):
                self.found += 1
                return "found", f"Found in {self.named(target)}."
        why = f"Not found in {' or '.join(self.named(target) for target in cited)}."
        self.problem("quotation", text, why)
        return "missing", why

    # Markdown

    def passage(self, parts, line):
        """The HTML of each part of one passage: a paragraph, a heading, a list item, or a table row.
        A quotation is checked against the citations of its own passage."""
        self.block += 1
        self.line = line
        targets = {}
        for part in parts:
            for match in CITATION.finditer(CODE_SPAN.sub(lambda code: " " * len(code[0]), part)):
                targets[match[1]] = self.cite(match[1])
        cited = list(dict.fromkeys(target for target, _ in targets.values() if target))
        unresolved = any(target is None for target, _ in targets.values())
        return [self.inline(part, targets, cited, unresolved) for part in parts]

    def inline(self, text, targets, cited, unresolved, quoting=False):
        out, position = [], 0
        for match in INLINE.finditer(text):
            kind = cast(str, match.lastgroup)  # Every alternative in INLINE has a named group, so one always matched.
            if kind in ("curly", "straight") and quoting:
                continue
            out.append(html.escape(text[position:match.start()]))
            position = match.end()
            inner = match[kind]
            again = lambda value, quoted=quoting: self.inline(value, targets, cited, unresolved, quoted)
            if kind == "code":
                out.append(f"<code>{html.escape(inner)}</code>")
            elif kind == "cite":
                target, problem = targets.get(inner) or self.resolve(inner)
                if target:
                    ident, message, evidence = target
                    address = "/#" + url_quote(ident, safe="") + ("" if message is None else f"/m{message + 1}")
                    title = str(self.records[ident]["summary"].get("title") or ident)
                    label = inner.strip()
                    if evidence is not None:
                        address = "/?evidence=" + url_quote(evidence, safe="") + address[1:]
                        label = self.records[ident]["trajectory"]["brief_evidence"][evidence]["label"]
                    out.append(f'<a class="cite" href="{html.escape(address)}" title="{html.escape(title)}">{html.escape(label)}</a>')
                else:
                    out.append(f'<span class="cite unresolved" title="{html.escape(problem)}">{html.escape(inner.strip())}</span>')
            elif kind == "url":
                out.append(f'<a href="{html.escape(match["url"])}" target="_blank" rel="noopener noreferrer">{again(match["label"])}</a>')
            elif kind == "strong":
                out.append(f"<strong>{again(inner)}</strong>")
            elif kind in ("em", "under"):
                out.append(f"<em>{again(inner)}</em>")
            else:
                state, why = self.quotation(inner, cited, unresolved)
                marks = "“”" if kind == "curly" else '""'
                out.append(f'<span class="quote {state}" title="{html.escape(why)}">{html.escape(marks[0])}'
                           f"{again(inner, True)}{html.escape(marks[1])}</span>")
        out.append(html.escape(text[position:]))
        return "".join(out)

    def anchor(self):
        return f' id="b{self.block}"'

    def render(self, text):
        lines = text.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n").split("\n")
        index, out = 0, self.out
        starts = lambda line: bool(FENCE.match(line) or HEADING.match(line) or ITEM.match(line) or RULE.match(line)
                                   or line.lstrip().startswith(">"))
        end = front_end(lines)
        if end is not None:
            # Front matter is shown as written and holds nothing to check.
            out.append(f'<pre class="front">{html.escape(chr(10).join(lines[1:end]))}</pre>')
            index = end + 1
        while index < len(lines):
            line, first = lines[index], index + 1
            if not line.strip():
                index += 1
            elif fenced := FENCE.match(line):
                fence, body = fenced[1], []
                index += 1
                while index < len(lines) and not lines[index].strip().startswith(fence):
                    body.append(lines[index])
                    index += 1
                index += 1
                out.append(f"<pre>{html.escape(chr(10).join(body))}</pre>")
            elif headed := HEADING.match(line):
                marks, heading = headed.groups()
                if self.title is None:
                    self.title = shown(CITATION.sub("", heading).replace("*", "").replace("`", "")) or None
                rendered, = self.passage([heading], first)
                out.append(f"<h{len(marks)}{self.anchor()}>{rendered}</h{len(marks)}>")
                index += 1
            elif RULE.match(line):
                out.append("<hr>")
                index += 1
            elif line.lstrip().startswith(">"):
                quoted: list[str] = []
                paragraph: list[str] = []
                start = first
                while index <= len(lines):
                    inner = re.sub(r"^\s*>\s?", "", lines[index]) if index < len(lines) and lines[index].lstrip().startswith(">") else None
                    if inner is None or not inner.strip():
                        if paragraph:
                            rendered, = self.passage([" ".join(paragraph)], start)
                            quoted.append(f"<p{self.anchor()}>{rendered}</p>")
                            paragraph = []
                        if inner is None:
                            break
                    else:
                        if not paragraph:
                            start = index + 1
                        paragraph.append(inner.strip())
                    index += 1
                out.append(f"<blockquote>{''.join(quoted)}</blockquote>")
            elif ROW.match(line) and index + 1 < len(lines) and DIVIDER.match(lines[index + 1]) and "-" in lines[index + 1]:
                cells = lambda row: [cell.strip() for cell in re.split(r"(?<!\\)\|", row.strip().strip("|"))]
                head = self.passage(cells(line), first)
                out.append(f'<div class="table"><table><thead><tr{self.anchor()}>' + "".join(f"<th>{cell}</th>" for cell in head) + "</tr></thead><tbody>")
                index += 2
                while index < len(lines) and ROW.match(lines[index]):
                    row = self.passage(cells(lines[index]), index + 1)
                    out.append(f"<tr{self.anchor()}>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>")
                    index += 1
                out.append("</tbody></table></div>")
            elif ITEM.match(line):
                items: list[tuple[int, bool, list[str], int]] = []
                while index < len(lines):
                    item = ITEM.match(lines[index])
                    if item:
                        items.append((len(item[1].expandtabs(4)), item[2][0].isdigit(), [item[3]], index + 1))
                    elif not lines[index].strip():
                        # A blank line ends the list unless an item or an indented line follows it.
                        following = next((later for later in lines[index + 1:] if later.strip()), "")
                        if not (ITEM.match(following) or following[:1] in (" ", "\t")):
                            break
                    elif starts(lines[index]) and lines[index][:1] not in (" ", "\t"):
                        break
                    else:
                        items[-1][2].append(lines[index].strip())
                    index += 1
                open_lists: list[tuple[int, str]] = []
                for indent, ordered, words, start in items:
                    tag = "ol" if ordered else "ul"
                    while open_lists and indent < open_lists[-1][0]:
                        out.append(f"</li></{open_lists.pop()[1]}>")
                    if open_lists and indent == open_lists[-1][0]:
                        out.append("</li>")
                        if open_lists[-1][1] != tag:
                            # A numbered list after a bulleted one, or the reverse, is a list of its own.
                            out.append(f"</{open_lists.pop()[1]}><{tag}>")
                            open_lists.append((indent, tag))
                    else:
                        open_lists.append((indent, tag))
                        out.append(f"<{tag}>")
                    rendered, = self.passage([" ".join(words)], start)
                    out.append(f"<li{self.anchor()}>{rendered}")
                while open_lists:
                    out.append(f"</li></{open_lists.pop()[1]}>")
            else:
                paragraph = []
                while index < len(lines) and lines[index].strip() and not (paragraph and starts(lines[index])):
                    paragraph.append(lines[index].strip())
                    index += 1
                rendered, = self.passage([" ".join(paragraph)], first)
                out.append(f"<p{self.anchor()}>{rendered}</p>")


def check(text, records, binding=None, label_names=None):
    """A brief rendered against a collection: its page as HTML, how many of its citations resolve,
    how many of its quotations were found in the records their passages cite, and each problem."""
    brief = Brief(records)
    declared = declared_binding(text)
    provenance = "unbound"
    if declared:
        if not all(declared.get(key) for key in BINDING_FIELDS) or not re.fullmatch(r"[0-9a-f]{64}", declared["loupe_sha256"]):
            provenance = "invalid"
            message = "The brief's dataset binding needs one revision and one SHA-256 fingerprint."
        elif declared != binding:
            provenance = "mismatch"
            message = "The open dataset differs from the dataset bound to this brief."
        else:
            provenance = "verified"
        if provenance != "verified":
            brief.problems.append({"kind": "provenance", "text": "Dataset binding",
                                   "message": message, "anchor": None, "line": 1})
    comparisons = 0
    if "loupe-comparison" in text:
        from loupe_core.server.comparison_findings import verify
        text, comparisons = verify(text, records, binding, label_names or {}, brief.problems)
    brief.render(text)
    return {"comparisons": comparisons, "provenance": provenance, "title": brief.title, "html": "".join(brief.out), "citations": brief.citations, "resolved": brief.resolved,
            "quotations": brief.quotations, "found": brief.found, "problems": brief.problems}
