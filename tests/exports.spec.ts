import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';

function resolveExport(inputType: 'commonjs' | 'module', code: string) {
  return execFileSync(process.execPath, [`--input-type=${inputType}`, '--no-warnings', '-e', code], { cwd: import.meta.dirname }).toString().trim();
}

describe('package exports', () => {
  it('can be imported', () => {
    expect(resolveExport('module', 'const { createCluster } = await import(\'cluster-supervisor\'); console.log(typeof createCluster);')).toBe('function');
  });

  it('can be required', () => {
    expect(resolveExport('commonjs', 'const { createCluster } = require(\'cluster-supervisor\'); console.log(typeof createCluster);')).toBe('function');
  });
});
