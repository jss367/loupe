"""Play one GEPA run as replay frames, keyed by step and phase, with the marks, counts, and prompts each shows.

gepa_replay.build lines the lanes of one or more runs up into frames. This module also holds GEPA's Pareto
selection, which explains why a step picked its parent.
"""
import json
import math

from loupe_core.runs.gepa_facts import _plural, _validation_ids, _validation_size

# The position of the start, which comes before every step. A run may number its first step 0 or lower.
START = -math.inf


def _score(value):
    return f"{value:.3f}".rstrip("0").rstrip(".")


def pareto_front(scores, order):
    """The candidates GEPA's Pareto selection draws a parent from, and how many validation examples each is top on.
    `scores` maps each candidate in the pool to its per-example scores, keyed alike; `order` maps each to its
    validation score. As GEPA does, a candidate is dropped when every example it is top on also has another remaining
    candidate on top, trying the lowest-scoring first. GEPA draws the parent with chances in proportion to the counts."""
    ids = list(scores)
    examples = list(scores[ids[0]]) if ids else []
    fronts = []
    for example in examples:
        top = max(scores[cid][example] for cid in ids)
        fronts.append({cid for cid in ids if scores[cid][example] == top})
    remaining = sorted((cid for cid in ids if any(cid in front for front in fronts)), key=lambda cid: order[cid])
    dropped: set = set()
    changed = True
    while changed:
        changed = False
        for cid in remaining:
            if cid in dropped:
                continue
            others = set(remaining) - dropped - {cid}
            if all(front & others for front in fronts if cid in front):
                dropped.add(cid)
                changed = True
                break
    counts = {cid: sum(1 for front in fronts if cid in front) for cid in ids if cid in remaining and cid not in dropped}
    return dict(sorted(counts.items(), key=lambda item: (-item[1], ids.index(item[0]))))


class _Lane:
    """One run's frames, keyed by (position, phase). A position is START or a step's number. A run without steps
    places the candidates it kept at their own "step"."""

    def __init__(self, run, lane, diagram):
        self.run, self.lane, self.diagram = run, lane, diagram
        self.facts = run["replay"]
        self.cands = {c["id"]: c for c in run["cands"]}
        self.scored = 0
        self.pool, self.best = 0, None
        # The candidates in the pool, in the order they joined, and the steps since the best score last rose.
        self.members, self.since_best = [], 0
        self.kept = self.rejected = self.drawn = 0
        self.moments = {}
        self.prompts = {}
        # Each scored candidate's validation score at the position where it joined the pool.
        self.points = []
        # Every candidate's position where it joined the pool, scored or not, as (position, candidate ID).
        self.joined = []
        self.end = None
        self._play()

    def _key(self, cid):
        """The candidate's key in the replay's prompt table. Runs played side by side may share candidate IDs."""
        return str(cid) if self.lane is None else json.dumps([self.lane, str(cid)])

    def _shown(self, cid, label):
        """A prompt a mark can show, as {"id", "label"}, with the candidate's text added to the prompt table."""
        key = self._key(cid)
        if key not in self.prompts:
            cand = self.cands[cid]
            texts = cand["texts"]
            text = next(iter(texts.values())) if len(texts) == 1 else "\n\n".join(
                f"{name}:\n{value}" for name, value in texts.items())
            entry = {"label": f"Candidate {cid}", "text": text}
            # A diff against one parent says what the rewrite changed. A merge has no single parent to compare with.
            # A candidate may list the same parent twice, which is still a rewrite of that one parent.
            parents = list(dict.fromkeys(cand["parents"]))
            if len(parents) == 1 and parents[0] in self.cands:
                entry["parent"] = self._key(parents[0])
            self.prompts[key] = entry
            if "parent" in entry:
                self._shown(parents[0], None)
        return {"id": key, "label": label} if label else None

    def _examples(self, count, kind=""):
        facts = self.facts
        text = _plural(count, f"{kind} {facts['example_noun']}".strip())
        if facts["calls_per_example"] > 1:
            text += f" ({_plural(count * facts['calls_per_example'], facts['call_noun'])})"
        return text

    def _move(self, transfers, route, count, examples=None, prompts=None, noun=None, behind=None, link=None, scores=None):
        """Add `count` items along `route`. Items that share an edge with ones already moving add to its count.
        `examples` lists the IDs of the examples that move, so the count can list their records. `prompts` lists the
        prompts that move, as _shown returns them, so the count can show their text. `noun` names one item, so the
        count can say what it counts. `behind` is (count, noun, which) for the examples that the items came from, when
        one example makes several items. `which` is the set of those examples' IDs, or None when the run doesn't say
        which they were. `link` explicitly names records for other items, such as model reports.
        `scores` is the per-example score table, as _table returns it."""
        where = self.facts["example_records"]
        if link is None and examples is not None and where:
            link = {"dataset": where["dataset"], **({"project": where["project"]} if "project" in where else {}),
                    "records": {where["field"]: list(examples)}}
        for source, target in route:
            transfer = {"source": source, "target": target, "count": count, "noun": noun}
            if behind is not None:
                # The examples, their name, which they are, and how many scorings of them the count adds up.
                count_behind, example, which = behind
                transfer["behind"] = {"count": count_behind, "noun": example, "which": which, "times": 1}
            if prompts is not None:
                transfer["prompts"] = list(prompts)
            if scores is not None:
                transfer["scores"] = scores
            if link is not None:
                transfer.update({**link, "records": {k: list(v) if isinstance(v, list) else v
                                                     for k, v in link["records"].items()}})
            self._join(transfers, transfer)

    def _reports(self, cid, examples):
        """The records of the reports that candidate `cid` wrote on `examples`, or None when the run doesn't say."""
        where = self.facts["report_records"]
        if where is None or cid is None or examples is None:
            return None
        records = {**where["match"], where["candidate_field"]: str(cid), where["example_field"]: list(examples)}
        return {"dataset": where["dataset"], **({"project": where["project"]} if "project" in where else {}),
                "records": records}

    def _table(self, columns, ids, labels=None):
        """A table of per-example scores: one column per (heading, candidate ID or None, scores), each score list in
        the order of `ids`, and one row per example. `ids` lists the examples, or is None when the run doesn't say,
        and then the rows take their `labels`, or are numbered. A row names the reports behind its scores when the
        run says where they are and which example the row is."""
        where, calls = self.facts["report_records"], self.facts["calls_per_example"]
        cids = list(dict.fromkeys(str(cid) for _, cid, _ in columns if cid is not None))
        rows = []
        for n in range(len(columns[0][2])):
            example = None if ids is None else ids[n]
            label = str(example) if example is not None else f"#{n + 1}" if labels is None else str(labels[n])
            row: dict = {"label": label, "values": [scores[n] for _, _, scores in columns]}
            if where is not None and example is not None and cids:
                row.update({"dataset": where["dataset"], **({"project": where["project"]} if "project" in where else {}),
                            "records": {**where["match"], where["candidate_field"]: cids[0] if len(cids) == 1 else cids,
                                        where["example_field"]: example},
                            "count": calls * len(cids)})
            rows.append(row)
        return {"heading": self.facts["example_noun"].capitalize(), "columns": [heading for heading, _, _ in columns],
                "rows": rows}

    @staticmethod
    def _merged_table(mine, theirs):
        """Two score tables as one, with the columns of both. Rows with the same label line up, so tables that name an
        example twice can't be joined, and give None."""
        labels = [[row["label"] for row in table["rows"]] for table in (mine, theirs)]
        if mine["heading"] != theirs["heading"] or any(len(set(names)) != len(names) for names in labels):
            return None
        width = len(mine["columns"]) + len(theirs["columns"])
        rows: dict = {}
        for table, offset in ((mine, 0), (theirs, len(mine["columns"]))):
            for row in table["rows"]:
                joined = rows.setdefault(row["label"], {"label": row["label"], "values": [None] * width})
                joined["values"][offset:offset + len(row["values"])] = row["values"]
                if "records" not in row:
                    continue
                if "records" not in joined:
                    joined.update({k: v for k, v in row.items() if k in ("dataset", "project", "count")},
                                  records=dict(row["records"]))
                    continue
                # Both rows name one example's reports, so only the candidate field differs: list both candidates.
                field = next((k for k, v in row["records"].items() if joined["records"].get(k) != v), None)
                if field is None:
                    continue
                known = joined["records"][field]
                known = known if isinstance(known, list) else [known]
                more = row["records"][field]
                joined["records"][field] = known + [v for v in (more if isinstance(more, list) else [more]) if v not in known]
                joined["count"] += row["count"]
        return {"heading": mine["heading"], "columns": mine["columns"] + theirs["columns"], "rows": list(rows.values())}

    def _join(self, transfers, transfer):
        """Add a transfer, or add its count to the one already on the same edge, with the records of both."""
        same = next((t for t in transfers if t["source"] == transfer["source"] and t["target"] == transfer["target"]), None)
        if same is None:
            transfers.append(dict(transfer))
            return
        same["count"] += transfer["count"]
        if same.get("noun") != transfer.get("noun"):
            # Items of two kinds share the connection, so the count has no one name.
            same["noun"] = None
            same.pop("behind", None)
        else:
            self._join_behind(same, transfer.get("behind"))
        if ("prompts" in same) != ("prompts" in transfer):
            # Some of the prompts are unknown, so the count can't show all of them.
            same.pop("prompts", None)
        elif "prompts" in same:
            known = {p["id"] for p in same["prompts"]}
            same["prompts"] = same["prompts"] + [p for p in transfer["prompts"] if p["id"] not in known]
        if "scores" in same:
            # Some of the items have no known scores, so the count can't show them all.
            table = self._merged_table(same["scores"], transfer["scores"]) if "scores" in transfer else None
            if table is None:
                del same["scores"]
            else:
                same["scores"] = table
        if "records" not in same:
            return
        mine, theirs = same["records"], transfer.get("records")
        # The two sets of records join when they differ only in the values of one listed field: the examples of one
        # dataset, or the reports of one candidate. Otherwise one filter can't select both, so the count lists none.
        listed = [k for k in mine if isinstance(mine[k], list)]
        joins = (theirs is not None and same.get("dataset") == transfer.get("dataset")
                 and same.get("project") == transfer.get("project") and set(mine) == set(theirs) and len(listed) == 1
                 and isinstance(theirs[listed[0]], list) and all(mine[k] == theirs[k] for k in mine if k != listed[0]))
        if not joins:
            for key in ("records", "dataset", "project"):
                same.pop(key, None)
            return
        field = listed[0]
        known = set(map(str, mine[field]))
        same["records"] = {**mine, field: mine[field] + [e for e in theirs[field] if str(e) not in known]}

    @staticmethod
    def _join_behind(same, more):
        """Add the examples behind another count on the same connection. `count` is how many examples there are,
        `which` identifies them, and each was scored `times` times. The same examples scored again are not more
        examples, and other examples scored as often add to them. When the run doesn't say which examples a count
        came from, the two sets partly overlap, or the two were scored a different number of times, the sum has no
        simple account. The count then says nothing: `count` and `which` are None, and stay None whatever joins
        later, because no later count can say which examples the earlier ones shared."""
        have = same.get("behind")
        if not have:
            return
        known = (more and have["noun"] == more["noun"] and have["count"] is not None and more["count"] is not None
                 and have["which"] is not None and more["which"] is not None)
        if known and have["which"] == more["which"]:
            have["times"] += more["times"]
        elif known and not have["which"] & more["which"] and have["times"] == more["times"]:
            have["count"] += more["count"]
            have["which"] = have["which"] | more["which"]
        else:
            # The count still adds up scorings of examples, so it keeps that, but it can't say how many examples.
            have["count"] = have["which"] = None

    def _mark(self, part, text, detail=None, scores=None):
        mark = {"stage": self.diagram.parts[part], "text": text}
        if detail:
            mark["detail"] = detail
        if scores is not None:
            mark["scores"] = scores
        return mark

    def _scoring(self, examples, kind, ids=None, prompt=None, which=None, cid=None):
        """The transfers of one scoring: the examples and the prompt reach the model, and its outputs the scorer.
        `kind` says which examples they are, "training" or "validation". `ids` lists the examples, so the count of
        those reaching the model can list their records. `prompt` is the scored prompt as _shown returns it, or None
        when the run doesn't say which candidate it was. `which` identifies the examples when `ids` is not given. `cid` identifies the candidate that wrote the model reports."""
        facts = self.facts
        calls = examples * facts["calls_per_example"]
        example = f"{kind} {facts['example_noun']}"
        transfers: list = []
        # One example may take several calls. The count then names the calls and says how many examples they are.
        # With one call each, the count names the examples, until candidates scored on the same frame score the same
        # examples again (see _add).
        noun = facts["call_noun"] if facts["calls_per_example"] > 1 else example
        self._move(transfers, self.diagram.route("examples", "model"), calls, ids, noun=noun,
                   behind=(examples, example, frozenset(map(str, ids)) if ids is not None else which))
        self._move(transfers, self.diagram.route("prompt", "model"), 1, prompts=None if prompt is None else [prompt],
                   noun="prompt")
        self._move(transfers, self.diagram.route("model", "scorer"), calls, noun="output", link=self._reports(cid, ids))
        self.scored += calls
        return transfers

    def _scored_mark(self):
        return self._mark("model", f"{_plural(self.scored, self.facts['call_noun'])} scored",
                          "Every scoring so far. One scored by several candidates counts each time.")

    def _rules(self):
        """The run's stopping rules as a sentence, or "" when the run file states none."""
        limit, gain = self.facts["max_steps"], self.facts["steps_without_gain"]
        if gain is not None:
            return f" The run stops after {_plural(gain, 'step')} without a better one" + \
                (f", or at {_plural(limit, 'step')}." if limit is not None else ".")
        return f" The run stops at {_plural(limit, 'step')}." if limit is not None else ""

    def _pool_mark(self, rose=False, counted=False):
        """The prompt stage's mark: the pool's size and best score. `rose` says the best score rose on this frame,
        and `counted` that a step just ended, so the mark counts the steps without a better score."""
        text = f"pool {self.pool}"
        if self.best:
            text += f" · new best {_score(self.best[1])}" if rose else f" · best {_score(self.best[1])}"
        gain = self.facts["steps_without_gain"]
        if counted and not rose and gain is not None:
            text += f" · {self.since_best} of {gain} steps without a better score"
        detail = f"Candidate {self.best[0]} has the best validation score." + self._rules() if self.best else None
        mark = self._mark("prompt", text, detail)
        if rose:
            mark["highlight"] = True
        return mark

    def _unchanged_pool(self, why=None):
        """The prompt stage's mark at the end of a step that added nothing to the pool, after `why` when given."""
        mark = self._pool_mark(counted=True)
        if why:
            mark["text"] = f"{why} · {mark['text']}"
        if self.best:
            mark["prompts"] = [self._shown(self.best[0], f"Candidate {self.best[0]}, the best so far")]
        return mark

    def _trial_mark(self, new, made):
        """The prompt stage's mark while a kept rewrite (`new`) is on trial, before it joins the pool. The pool's size
        and best score stay as they were until then. The detail states only what the run file records: that the
        rewrite was kept, and whether it has a validation score to join the pool with."""
        mark = self._pool_mark(counted=self.since_best > 0)
        mark["text"] = f"trying candidate {new} · {mark['text']}"
        joins = "after it is scored on the validation examples" if self.cands[new]["score"] is not None \
            else "without a validation score"
        trial = f"Candidate {new}, {made}, was kept on this batch. It joins the pool on the next frame, {joins}."
        mark["detail"] = trial + (" " + mark["detail"] if mark.get("detail") else "")
        mark["prompts"] = [self._shown(new, f"Candidate {new}, {made} on trial")]
        return mark

    def _end_step(self, rose):
        self.since_best = 0 if rose else self.since_best + 1

    def _selection_mark(self, parent):
        """The selector's mark on a step that rewrites one parent: which candidate it picked, and why when the run
        file says how GEPA picks. None when the diagram has no selector stage."""
        if "selector" not in self.diagram.parts:
            return None
        how, noun = self.facts["selection"], self.facts["example_noun"]
        text, detail = f"picks candidate {parent}", None
        if how == "current_best" and self.best:
            text += ", the best so far" if self.best[0] == parent else ""
            detail = "The run picks the candidate with the best validation score" + (
                "." if self.best[0] == parent else f", which was candidate {self.best[0]}, so the run file's scores "
                "differ from the ones GEPA used.")
        elif how == "pareto":
            rule = (f"GEPA draws each step's parent from the candidates with the top validation score on at least one "
                    f"{noun}, with chances in proportion to how many. It leaves out a candidate when every {noun} it "
                    "is top on also has another of them on top.")
            members = [self.cands[cid] for cid in self.members]
            keys = set(members[0]["subscores"]) if members and members[0]["subscores"] else None
            if keys is None or any(not c["subscores"] or set(c["subscores"]) != keys for c in members):
                detail = rule + " Some candidates in the pool have no per-example scores, so the replay cannot say " \
                    "which ones qualified."
            else:
                # A candidate may have per-example scores but no overall score; GEPA's overall score is their mean.
                front = pareto_front({c["id"]: c["subscores"] for c in members},
                                     {c["id"]: c["score"] if c["score"] is not None
                                      else sum(c["subscores"].values()) / len(c["subscores"]) for c in members})
                listed = ", ".join(f"candidate {cid} ({count})" for cid, count in front.items())
                found = f" Only candidate {next(iter(front))} qualified." if len(front) == 1 else \
                    f" {_plural(len(front), 'candidate')} qualified, with the {noun}s each is top on: {listed}."
                if parent in front:
                    text += f" · top on {front[parent]} of {_plural(len(keys), noun)}"
                    share = front[parent] / sum(front.values())
                    detail = rule + found + (f" Candidate {parent} had a {share:.0%} chance." if len(front) > 1 else "")
                else:
                    detail = rule + found + f" Candidate {parent} is not among them, so the run file's scores differ " \
                        "from the ones GEPA used."
        return {"stage": self.diagram.parts["selector"], "text": text, **({"detail": detail} if detail else {})}

    def _validate(self, ids, position, counted=False):
        """Score candidates on the validation examples and add them to the pool. Returns (transfers, marks, text,
        result). `result` is the score of the one candidate scored, apart from `text`, so that runs side by side
        can say once what they all did. It is None when the frame scores several candidates or none. `counted` says
        the frame ends a step, so the pool's mark counts the steps without a better score."""
        transfers: list = []
        said: list = []
        shown: list = []
        tables: list = []
        rose = False
        for cid in ids:
            cand = self.cands[cid]
            self.pool += 1
            self.members.append(cid)
            self.joined.append((position, cid))
            shown.append(cid)
            if cand["score"] is None:
                said.append((f"candidate {cid} joins the pool without a validation score", None))
                continue
            size = _validation_size(self.run, cand)
            ids = _validation_ids(self.run, cand)
            ids = ids if ids is not None and len(ids) == size else None
            # Without listed IDs, a run's candidates still name their examples the same way: by the keys of their
            # subscores, or, when no candidate has subscores, as the whole validation set. A candidate without
            # subscores in a run whose others have them scored examples the run doesn't name.
            which = None if self.facts["validation_ids"] is not None else \
                frozenset(cand["subscores"]) if cand["subscores"] else \
                None if any(c["subscores"] for c in self.cands.values()) else frozenset(["the validation set"])
            scoring = self._scoring(size, "validation", ids,
                                    self._shown(cid, f"Candidate {cid}, scored on the validation examples"), which, cid=cid)
            table = self._table([(f"Candidate {cid}", cid, list(cand["subscores"].values()))], ids,
                                list(cand["subscores"])) if cand["subscores"] else None
            if "selector" in self.diagram.parts:
                self._move(scoring, self.diagram.route("scorer", "selector"), size, noun="score", scores=table)
            else:
                tables.append((cid, table))
            for t in scoring:
                self._join(transfers, t)
            new_best = self.best is None or cand["score"] > self.best[1]
            if new_best:
                self.best = (cid, cand["score"])
                rose = rose or position != START
            self.points.append({"position": position, "candidate": str(cid), "score": cand["score"], "best": new_best})
            said.append((f"candidate {cid} scores {self._examples(size, 'validation')}",
                         _score(cand["score"]) + (", the best so far" if new_best and self.pool > 1 else "")))
        marks = [self._scored_mark()] if transfers else []
        if tables and all(table is not None for _, table in tables):
            table = tables[0][1]
            for _, more in tables[1:]:
                table = table and self._merged_table(table, more)
            marks.append(self._mark("scorer", "validation " + ", ".join(
                f"{cid}: {_score(self.cands[cid]['score'])}" for cid, _ in tables) if len(tables) > 1
                else f"validation {_score(self.cands[tables[0][0]]['score'])}",
                "Each validation example's score.", table))
        if counted:
            self._end_step(rose)
        mark = self._pool_mark(rose, counted)
        best = self.best[0] if self.best else None
        start = self.pool == len(shown)
        joined = "a starting prompt" if start else "joins the pool on this step"
        # At the start the mark's detail already names the best starting prompt.
        mark["prompts"] = [self._shown(cid, f"Candidate {cid}, {joined}" + (", the best so far" if cid == best and not start else ""))
                           for cid in shown]
        if best is not None and best not in shown:
            mark["prompts"].append(self._shown(best, f"Candidate {best}, the best so far"))
        marks.append(mark)
        if len(said) == 1:
            return transfers, marks, *said[0]
        return transfers, marks, "; ".join(f"{text}: {result}" if result else text for text, result in said), None

    def _add(self, position, phase, text, transfers, marks, kind="rewrite", result=None):
        """`kind` says how the frame's new prompt was made: a "rewrite" of one parent, a "merge" of several, or, in a
        run without steps, a "write" from its parents. `result` is the outcome that follows `text` after a colon."""
        for transfer in transfers:
            noun, behind = transfer.pop("noun", None), transfer.pop("behind", None)
            # A count that names the examples, one call each, counts scorings once some example is scored again.
            if noun and behind and behind["noun"] == noun and (behind["count"] is None or behind["times"] > 1):
                noun = "scoring"
            if noun:
                transfer["unit"] = noun if transfer["count"] == 1 else noun + "s"
            # The examples behind the count, unless the count already is them.
            if noun and behind and behind["count"] is not None and behind["count"] != transfer["count"]:
                transfer["detail"] = f"From {_plural(behind['count'], behind['noun'])}" + (
                    f", each scored {behind['times']} times." if behind["times"] > 1 else ".")
        for item in [*transfers, *marks]:
            if self.lane is not None:
                item["lane"] = self.lane
        self.moments[(position, phase)] = {"text": text, "result": result, "transfers": transfers, "marks": marks,
                                           "kind": kind}

    def _play(self):
        steps = self.facts["steps"]
        kept_by_step = {s["candidate"] for s in steps or [] if s["accepted"]}
        seeds = [c["id"] for c in self.run["cands"] if c["id"] not in kept_by_step] if steps is not None \
            else [c["id"] for c in self.run["cands"] if not c["parents"]]
        transfers, marks, text, result = self._validate(seeds, START)
        self._add(START, "validation", text, transfers, marks, result=result)
        if steps is None:
            self._play_kept(seeds)
        else:
            for step in steps:
                self._play_step(step["number"], step)
        # The run's own choice, which a run file may declare, so the overview and the GEPA page name the same one.
        best = self.run["best"]
        if best is not None:
            score = self.cands[best]["score"]
            reason = self.stop_reason()
            self.end = self._mark("prompt", f"best: candidate {best}" + (f" · {_score(score)}" if score is not None else ""),
                                  f"{_plural(self.pool, 'candidate')} in the pool at the end of the run."
                                  + (f" The run {reason}." if reason else ""))
            self.end["prompts"] = [self._shown(best, f"Candidate {best}, the run's best")]
            if self.lane is not None:
                self.end["lane"] = self.lane

    def stop_reason(self):
        """Why the run ended, from the stopping rules its file states, or None when it states none. The steps without
        gain are the recorded steps after the last best, all of them when the best was found at the start."""
        facts, steps = self.facts, self.facts["steps"]
        if not steps or (facts["max_steps"] is None and facts["steps_without_gain"] is None):
            return None
        last = steps[-1]["number"]
        if facts["max_steps"] is not None and len(steps) == facts["max_steps"]:
            return f"stopped at the {facts['max_steps']}-step limit"
        found = [p["position"] for p in self.points if p["best"]]
        # Step numbers may skip, so count the recorded steps rather than subtract their numbers.
        without_gain = len(steps) if not found or found[-1] == START \
            else sum(1 for s in steps if s["number"] > found[-1])
        if facts["steps_without_gain"] is not None and without_gain >= facts["steps_without_gain"]:
            return f"stopped after {facts['steps_without_gain']} steps without a better validation score"
        return f"stopped at step {last}, which the stopping rules in the run file don't explain"

    def _play_kept(self, seeds):
        """Without recorded steps: each kept candidate is proposed from its parents and scored on validation, at the
        candidate's own step. Candidates that share a step share its frames."""
        kept: dict = {}
        for cand in self.run["cands"]:
            if cand["id"] not in seeds:
                kept.setdefault(cand["step"], []).append(cand)
        for step in sorted(kept):
            # Candidate steps are read as floats. A whole one is labeled "Step 5", as a recorded step is.
            position = int(step) if step.is_integer() else step
            transfers: list = []
            self._move(transfers, self.diagram.route("proposer", "prompt"), len(kept[step]), noun="prompt",
                       prompts=[self._shown(cand["id"], f"Candidate {cand['id']}, written on this step") for cand in kept[step]])
            text = "; ".join(f"candidate {cand['id']} is written from "
                             + " and ".join(f"candidate {p}" for p in cand["parents"]) for cand in kept[step])
            self._add(position, "write", text, transfers, [], "write")
            transfers, marks, text, result = self._validate([cand["id"] for cand in kept[step]], position)
            self._add(position, "validation", text, transfers, marks, "write", result)

    def _play_step(self, position, step):
        examples, parents = step["examples"], step["parents"]
        named = " and ".join(f"candidate {p}" for p in parents) or "a candidate"
        again = named if parents else "that candidate"
        merge = len(parents) > 1
        # GEPA scores a merge on validation examples, and takes its parents' scores from their validation scores.
        batch = self._examples(examples, "validation" if merge else "training")
        proposer = self.diagram.parts["proposer"]
        if not merge:
            parent = self._shown(parents[0], f"Candidate {parents[0]}, the parent scored on this batch") \
                if len(parents) == 1 else None
            transfers = self._scoring(examples, "training", step["drawn"], parent, cid=parents[0] if len(parents) == 1 else None)
            self.drawn += examples
            drawn = self._mark("examples", f"{_plural(self.drawn, 'training ' + self.facts['example_noun'])} drawn",
                               f"The run has {_plural(self.facts['training_examples'], 'training ' + self.facts['example_noun'])}."
                               if self.facts["training_examples"] else None)
            text = f"{named} scores {batch}"
            marks = [drawn, self._scored_mark()]
            if len(parents) == 1 and (picked := self._selection_mark(parents[0])):
                marks.append(picked)
            if not step["proposed"]:
                text += ", and no rewrite is proposed"
                self._end_step(False)
                marks.append(self._unchanged_pool())
            self._add(position, "parent", text, transfers, marks)
        if not step["proposed"]:
            return
        if merge:
            self._add(position, "rewrite", f"{named} are combined into one prompt", [],
                      [{"stage": proposer, "text": f"combining {' and '.join(map(str, parents))}"}], "merge")
        else:
            transfers = []
            route = [*self.diagram.route("scorer", "selector"), *self.diagram.route("selector", "proposer")] \
                if "selector" in self.diagram.parts else self.diagram.route("scorer", "proposer")
            parent_scores = None if step["parent_scores"] is None or len(parents) != 1 else self._table(
                [(f"Candidate {parents[0]}", parents[0], step["parent_scores"])], step["drawn"])
            self._move(transfers, route, examples, noun=f"scored {self.facts['example_noun']}", scores=parent_scores)
            self._add(position, "rewrite", f"a rewrite of {again} is proposed from the {self._examples(examples, 'scored')}",
                      transfers, [])
        transfers = []
        made = "the combined prompt" if merge else "the rewrite"
        # A rejected rewrite's text isn't in the run file, so only a kept one can be shown.
        new = step["candidate"] if step["accepted"] else None
        self._move(transfers, self.diagram.route("proposer", "prompt"), 1, noun="prompt",
                   prompts=None if new is None else [self._shown(new, f"Candidate {new}, {made}")])
        for t in self._scoring(examples, "validation" if merge else "training", step["drawn"],
                               None if new is None else self._shown(new, f"Candidate {new}, {made} scored on this batch"), cid=new):
            self._join(transfers, t)
        before, after = step["parent_score"], step["proposal_score"]
        scores = f"{_score(before)} → {_score(after)}" if before is not None and after is not None else ""
        if step["accepted"]:
            self.kept += 1
            outcome = f"kept as candidate {step['candidate']}"
        else:
            self.rejected += 1
            outcome = "rejected"
        tally = {"stage": proposer, "text": f"{self.kept} kept · {self.rejected} rejected"}
        if step["accepted"]:
            tally["prompts"] = [self._shown(step["candidate"], f"Candidate {step['candidate']}, {made} kept on this step")]
        marks = [self._scored_mark(), tally]
        if step["accepted"]:
            marks.append(self._trial_mark(new, made))
        else:
            self._end_step(False)
            marks.append(self._unchanged_pool(f"{made.removeprefix('the ')} rejected"))
        columns = []
        if step["parent_scores"] is not None:
            columns.append((f"Candidate {parents[0]}" if len(parents) == 1 else "Parent",
                            parents[0] if len(parents) == 1 else None, step["parent_scores"]))
        if step["proposal_scores"] is not None:
            columns.append((f"Candidate {new}" if new is not None else made.removeprefix("the ").capitalize(), new,
                            step["proposal_scores"]))
        table = self._table(columns, step["drawn"]) if columns else None
        if scores:
            marks.append(self._mark("scorer", f"batch {scores}",
                                    "The parent's score on this step's batch, then the rewrite's score on the same batch.", table))
        elif table is not None:
            marks.append(self._mark("scorer", "batch scores", "Each example's score on this step's batch.", table))
        what = "the combined prompt" if merge else "the rewrite"
        same = "" if merge else "the same "
        self._add(position, "proposal", f"{what} scores {same}{batch}", transfers, marks, "merge" if merge else "rewrite",
                  f"{scores + ', ' if scores else ''}{outcome}")
        if step["accepted"]:
            transfers, marks, text, result = self._validate([step["candidate"]], position, counted=True)
            self._add(position, "validation", text, transfers, marks, "merge" if merge else "rewrite", result)
