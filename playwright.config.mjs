import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';

// A server started with a dataset lists it among the recent ones. The fixture servers keep that list
// here, away from the list of whoever runs the tests. The server for the recent list has its own.
process.env.LOUPE_RECENT = fileURLToPath(new URL('.context/recent-fixtures.json', import.meta.url));

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.mjs',
  outputDir: '.context/test-results',
  use: {baseURL: 'http://127.0.0.1:8791', viewport: {width: 1280, height: 900}},
  webServer: [{
    command: '.venv/bin/python tests/serve_fixture.py',
    url: 'http://127.0.0.1:8791/api/meta',
    reuseExistingServer: false,
  }, {
    command: '.venv/bin/python server.py --conversations examples/conversations.json --port 8792',
    url: 'http://127.0.0.1:8792/api/meta',
    reuseExistingServer: false,
  }, {
    command: '.venv/bin/python tests/serve_benchmark_fixture.py',
    url: 'http://127.0.0.1:8793/api/meta',
    reuseExistingServer: false,
  }, {
    command: '.venv/bin/python tests/serve_stride_fixture.py',
    url: 'http://127.0.0.1:8798/api/meta',
    reuseExistingServer: false,
  }, {
    // Synthetic records that carry a judge's verdicts and scores.
    command: '.venv/bin/python server.py --conversations tests/judged.jsonl --port 8800',
    url: 'http://127.0.0.1:8800/api/meta',
    reuseExistingServer: false,
  }, {
    // Synthetic records that two judges assessed, in their `judges` field.
    command: '.venv/bin/python server.py --conversations tests/judges.jsonl --port 8796',
    url: 'http://127.0.0.1:8796/api/meta',
    reuseExistingServer: false,
  }, {
    // No dataset on the command line, and a data directory without Gloom: Loupe starts empty.
    command: 'LOUPE_DATA_DIR=.context/no-data .venv/bin/python server.py --port 8794',
    url: 'http://127.0.0.1:8794/api/meta',
    reuseExistingServer: false,
  }, {
    // No dataset, an empty recent list, and the example work index, for the tests of the start pages and the recent lists.
    command: 'rm -rf .context/recent && mkdir -p .context/recent/data && LOUPE_RECENT=.context/recent/recent.json LOUPE_DATA_DIR=.context/recent/data LOUPE_OVERSIGHT_WORK=examples/oversight-work.json .venv/bin/python server.py --port 8795',
    url: 'http://127.0.0.1:8795/api/meta',
    reuseExistingServer: false,
  }, {
    // Dataset catalogs for two projects that start missing, so the page creates them.
    command: 'rm -rf .context/catalog .context/second-project && mkdir -p .context/catalog .context/second-project && LOUPE_DATA_DIR=.context/no-data .venv/bin/python server.py --catalog .context/catalog/datasets.yaml .context/second-project/datasets.yaml --port 8799',
    url: 'http://127.0.0.1:8799/api/meta',
    reuseExistingServer: false,
  }, {
    // An event log that starts empty, for the test that reads what the server and the page write to it.
    command: 'rm -f .context/events.jsonl && .venv/bin/python server.py --conversations examples/conversations.json --port 8797 --log .context/events.jsonl',
    url: 'http://127.0.0.1:8797/api/meta',
    reuseExistingServer: false,
  }],
});
