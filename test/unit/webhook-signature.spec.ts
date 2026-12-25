import { verifySignature } from '../../src/payments/webhook-signature';

const secret = 'whsec_example';
const body = Buffer.from('{"id":"evt_1"}');
const t = 1_700_000_000;
// Computed with OpenSSL, not with our own code:
// printf '%s' '1700000000.{"id":"evt_1"}' | openssl dgst -sha256 -hmac whsec_example
const v1 = '2f6f24854ba5c8d505c37e6fc0a06fc74456f1a4042208e7acdd4bd0bdbd599e';
const header = `t=${t},v1=${v1}`;

describe('verifySignature', () => {
  it('agrees with OpenSSL', () => {
    expect(verifySignature(header, body, secret, t)).toBe('valid');
    expect(verifySignature(`t=${t}, v1=${v1.toUpperCase()}`, body, secret, t)).toBe('valid');
  });

  it('allows 300 seconds either way, and no more', () => {
    expect(verifySignature(header, body, secret, t + 300)).toBe('valid');
    expect(verifySignature(header, body, secret, t - 300)).toBe('valid');
    expect(verifySignature(header, body, secret, t + 301)).toBe('expired');
    expect(verifySignature(header, body, secret, t - 301)).toBe('expired');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['without t', `v1=${v1}`],
    ['without v1', `t=${t}`],
    ['with a changed time', `t=${t + 1},v1=${v1}`],
    ['with a time that is not a number', `t=now,v1=${v1}`],
    ['too short', `t=${t},v1=${v1.slice(2)}`],
    ['too long', `t=${t},v1=${v1}00`],
    ['not hex', `t=${t},v1=${'z'.repeat(64)}`],
    ['with one wrong digit', `t=${t},v1=${v1.slice(0, -1)}${v1.endsWith('0') ? '1' : '0'}`],
  ])('rejects a header %s', (_, bad) => {
    expect(verifySignature(bad, body, secret, t)).toBe('invalid');
  });

  it('rejects a changed body, another secret and a missing body', () => {
    expect(verifySignature(header, Buffer.from('{"id":"evt_2"}'), secret, t)).toBe('invalid');
    expect(verifySignature(header, body, 'whsec_other', t)).toBe('invalid');
    expect(verifySignature(header, undefined, secret, t)).toBe('invalid');
  });
});
