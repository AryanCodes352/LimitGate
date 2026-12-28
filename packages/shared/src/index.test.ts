import { describe, expect, it } from 'vitest';
import { port } from './index.js';
describe('port validation', () => {
  it('accepts valid ports and defaults', () => { expect(port(undefined, 4100)).toBe(4100); expect(port('1234', 4100)).toBe(1234); });
  it.each(['0', '65536', '1.2', 'bad', ''])('rejects %s', value => { expect(() => port(value, 4100)).toThrow(); });
});
