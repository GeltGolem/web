const { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');

const temp = mkdtempSync(join(tmpdir(), 'geltcode-syntax-'));
let count = 0;
function check(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (['.git', 'node_modules'].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) check(path);
        else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
            const source = readFileSync(path, 'utf8');
            const ext = entry.name.endsWith('.cjs') ? '.cjs' : '.mjs';
            const copy = join(temp, 'check' + ext);
            writeFileSync(copy, source);
            const result = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
            if (result.status !== 0) throw new Error(path + '\n' + result.stderr);
            count++;
        }
    }
}
try {
    check('.');
    console.log(`node --check: ${count} JavaScript files passed`);
} finally {
    rmSync(temp, { recursive: true, force: true });
}
