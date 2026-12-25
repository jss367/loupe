// Internal stdin bridge for export_trajectory.py; use the browser's renderer unchanged.
import {readFileSync} from 'node:fs';
import {staticViewer} from './sharing.mjs';

const {records, reviews} = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(staticViewer(records, {reviews}));
