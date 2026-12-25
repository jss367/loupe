// A page module as one classic script, for a jsdom window, which cannot load modules. Each
// `import {names} from './file.mjs'` becomes those names read from the imported file, whose own
// imports are inlined the same way, and `export` is dropped, so a test that evaluates the script can
// still reach the page's top-level names. The script is strict, as a module is.
// As in a browser, each file runs once, before the first file that imports it, so the modules of one
// page share its state. A file runs inside a function that returns the names other files import.
// `also` maps a file to names a test reads that the page module does not import, such as
// {'catalog-columns.mjs': ['twinsOf']}; they are imported after the page module's own imports.
import {readFileSync} from 'node:fs';

const read = name => readFileSync(new URL('../web/' + name, import.meta.url), 'utf8');
const IMPORT = /^import \{([^}]*)\} from (['"])\.\/([\w-]+\.mjs)\2;\n/gm;

export function pageScript(file, also = {}) {
  // Each file's names that some file imports, and its text with its imports replaced, in the order the files run.
  const wanted = new Map(), modules = [], running = new Set();
  const variable = name => '__' + name.replace(/\W/g, '_');
  const rewrite = text => text.replace(IMPORT, (_, names, quote, imported) => {
    if (running.has(imported)) throw Error(file + ' imports ' + imported + ' in a cycle, which this script cannot run.');
    if (!wanted.has(imported)) {
      wanted.set(imported, new Set());
      running.add(imported);
      modules.push([imported, rewrite(read(imported))]);
      running.delete(imported);
    }
    for (const name of names.split(',').map(item => item.trim()).filter(Boolean)) wanted.get(imported).add(name);
    return 'const {' + names + '} = ' + variable(imported) + ';\n';
  }).replace(/^export /gm, '');
  running.add(file);
  const extra = Object.entries(also).map(([imported, names]) => 'import {' + names.join(', ') + '} from \'./' + imported + '\';\n').join('');
  const page = rewrite(read(file) + '\n' + extra);
  return '"use strict";\n' + modules.map(([name, text]) => 'const ' + variable(name) + ' = (() => {\n' + text +
    '\nreturn {' + [...wanted.get(name)].join(', ') + '};\n})();\n').join('') + page;
}
