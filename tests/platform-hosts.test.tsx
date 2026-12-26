import { describe, expect, test } from 'bun:test';
import { isLocalHostname } from '../src/platform/hosts.ts';

describe('isLocalHostname IPv6 loopback handling', () => {
  test('treats bracketed and bare IPv6 loopback as local, with or without a port', () => {
    expect(isLocalHostname('localhost')).toBe(true);
    expect(isLocalHostname('LOCALHOST')).toBe(true);
    expect(isLocalHostname('127.0.0.1')).toBe(true);
    expect(isLocalHostname('::1')).toBe(true);
    expect(isLocalHostname('[::1]')).toBe(true);
    expect(isLocalHostname('  [::1]  ')).toBe(true);
    expect(isLocalHostname('[::1]:5173')).toBe(true);
    expect(isLocalHostname('localhost:5173')).toBe(true);
    expect(isLocalHostname('127.0.0.1:8095')).toBe(true);
  });

  test('does not treat remote hosts or other IPv6 literals as local', () => {
    expect(isLocalHostname('')).toBe(false);
    expect(isLocalHostname('example.com')).toBe(false);
    expect(isLocalHostname('localhost.example.com')).toBe(false);
    expect(isLocalHostname('127.0.0.2')).toBe(false);
    expect(isLocalHostname('::2')).toBe(false);
    expect(isLocalHostname('[::2]')).toBe(false);
    expect(isLocalHostname('[2001:db8::1]')).toBe(false);
    expect(isLocalHostname('2001:db8::1')).toBe(false);
    expect(isLocalHostname('[')).toBe(false);
  });
});
