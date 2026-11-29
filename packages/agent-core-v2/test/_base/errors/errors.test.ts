import { afterEach, describe, expect, it } from 'vitest';

import { isBlockedIp, isFakeIpAddress } from '#/app/plugin/networkSafety';

import {
  onUnexpectedError,
  resetUnexpectedErrorHandler,
  safelyCallListener,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';

describe('network safety address classification', () => {
  it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', 'fe80::1', '::ffff:192.168.1.1', '64:ff9b::192.0.2.1', '2002:c000:0201::1'])('blocks reserved address %s', (address) => {
    expect(isBlockedIp(address)).toBe(true);
  });

  it('blocks DNS rebinding candidates while allowing a public address', () => {
    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2001:4860:4860::8888')).toBe(false);
  });

  it('recognizes IPv4 and mapped IPv6 Fake-IP addresses', () => {
    expect(isFakeIpAddress('198.18.0.1')).toBe(true);
    expect(isFakeIpAddress('::ffff:198.19.0.1')).toBe(true);
    expect(isFakeIpAddress('93.184.216.34')).toBe(false);
  });
});

describe('onUnexpectedError + setUnexpectedErrorHandler', () => {
  afterEach(() => {
    resetUnexpectedErrorHandler();
  });

  it('default handler does not throw when passed a thrown error', () => {
    const captured: unknown[] = [];
    setUnexpectedErrorHandler((err) => {
      captured.push(err);
    });

    expect(() => onUnexpectedError(new Error('boom'))).not.toThrow();
    expect(captured).toHaveLength(1);
    expect((captured[0] as Error).message).toBe('boom');
  });

  it('setUnexpectedErrorHandler replaces the previous handler', () => {
    const aSeen: unknown[] = [];
    const bSeen: unknown[] = [];

    setUnexpectedErrorHandler((err) => aSeen.push(err));
    setUnexpectedErrorHandler((err) => bSeen.push(err));
    onUnexpectedError(new Error('after-replace'));

    expect(aSeen).toHaveLength(0);
    expect(bSeen).toHaveLength(1);
  });

  it('a throwing handler does not propagate', () => {
    setUnexpectedErrorHandler(() => {
      throw new Error('handler-boom');
    });

    expect(() => onUnexpectedError(new Error('original'))).not.toThrow();
  });

  it('resetUnexpectedErrorHandler restores the module default', () => {
    const seen: unknown[] = [];
    setUnexpectedErrorHandler((err) => seen.push(err));
    onUnexpectedError(new Error('with-custom'));
    expect(seen).toHaveLength(1);

    seen.length = 0;
    resetUnexpectedErrorHandler();
    onUnexpectedError(new Error('after-reset'));

    expect(seen).toHaveLength(0);
  });
});

describe('safelyCallListener', () => {
  afterEach(() => {
    resetUnexpectedErrorHandler();
  });

  it('invokes the listener', () => {
    let called = false;

    safelyCallListener(() => {
      called = true;
    });

    expect(called).toBe(true);
  });

  it('routes a thrown error to the installed handler', () => {
    const captured: unknown[] = [];
    setUnexpectedErrorHandler((err) => captured.push(err));

    expect(() =>
      safelyCallListener(() => {
        throw new Error('listener-boom');
      }),
    ).not.toThrow();

    expect(captured).toHaveLength(1);
    expect((captured[0] as Error).message).toBe('listener-boom');
  });
});
