# Agent guidelines

## What Loupe is for

Loupe is a general tool for looking at scalable oversight data. A researcher should be able to open the data from their own experiment and understand what happened, both the overall shape of the run and the details of single transcripts. The data can be agent transcripts, judge and monitor verdicts, prompt optimization runs such as GEPA, generation pipelines, or fine-tuning runs.

Loupe can know a lot about scalable oversight in general. Monitors, judges, positive labels, false-alarm budgets, red and blue teams, paired trajectories, prompt rewrites, rounds, retries, and checkpoints are all fair to build in. Loupe must not know about any one experiment. Every experiment describes itself in its data, and Loupe draws what the data declares.

### Rules for new work

- Read names from the data. Stage names, the connections between stages, side names in a pair, label names, which label counts as positive, metric names, grouping fields, and the noun a batch counts all come from the file. Don't branch on one experiment's identifiers. For example, use the stage's declared `kind` to choose its shape.
- Before you build something in, ask whether a different lab running a different oversight experiment could use it unchanged. If it only makes sense for one experiment, it belongs in that experiment's data or in the code that exports it.
- Extend a documented format before adding a new one. Loupe already reads conversation files, judge results, annotation layers, Oversight run files (stages and their connections, events, and batches), GEPA run files, and outcome comparisons. When a new experiment needs something, add an optional field to the closest format and document it in the README.
- Keep defaults neutral. When a file leaves something out, fall back to plain wording such as "item", "Newly flagged", or the stage's own ID. Don't fall back to one experiment's vocabulary.
- Reading a public, documented format is fine. Inspect logs, STRIDE transcripts, `GEPAResult.to_dict()`, and Hugging Face chat datasets are examples. Reading one team's internal output layout isn't. That conversion belongs in the experiment's repository, and it should write a Loupe format.
- Keep examples and test fixtures synthetic. Keep real datasets, logs, and exports outside the checkout or in the ignored `data/` directory. Check staged files for personal paths, credentials, and private project names.

## Review guidelines

- Loupe supports mouse and keyboard input only. Touch input is not a target, so don't flag issues that only affect touch devices, such as a missing `touch-action` on a drag target.
- The narrow-width layout is in scope. It is for small browser windows, and layout problems at narrow widths still count.
- Flag code that hard-codes one experiment's stage names, side names, labels, or field names, as described in [What Loupe is for](#what-loupe-is-for).
