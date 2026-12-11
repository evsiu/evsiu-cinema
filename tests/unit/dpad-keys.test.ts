// Remote key classification (web/src/nav/keys.ts): Fire TV / Samsung / LG / keyboard codes
import { describe, expect, it } from 'vitest';
import { dirOfKey, isBackKey } from '../../web/src/nav/keys';

describe('dirOfKey', () => {
  it('reads the WebView arrow codes and key names', () => {
    expect(dirOfKey({ keyCode: 38, key: 'ArrowUp' })).toBe('up');
    expect(dirOfKey({ keyCode: 40, key: 'ArrowDown' })).toBe('down');
    expect(dirOfKey({ keyCode: 37, key: 'ArrowLeft' })).toBe('left');
    expect(dirOfKey({ keyCode: 39, key: 'ArrowRight' })).toBe('right');
    expect(dirOfKey({ key: 'ArrowDown' })).toBe('down');
  });
  it('reads Android raw DPAD codes only when the event has no key name', () => {
    expect(dirOfKey({ keyCode: 19, key: 'Unidentified' })).toBe('up');
    expect(dirOfKey({ keyCode: 20, key: '' })).toBe('down');
    expect(dirOfKey({ keyCode: 21 })).toBe('left');
    expect(dirOfKey({ keyCode: 22, key: 'Unidentified' })).toBe('right');
    // a desktop Pause / CapsLock must not navigate
    expect(dirOfKey({ keyCode: 19, key: 'Pause' })).toBeUndefined();
    expect(dirOfKey({ keyCode: 20, key: 'CapsLock' })).toBeUndefined();
  });
  it('LG webOS: keyCode 19 is the remote\'s Pause, so raw Android codes never navigate there', () => {
    expect(dirOfKey({ keyCode: 19, key: 'Unidentified' }, true)).toBeUndefined();
    expect(dirOfKey({ keyCode: 20 }, true)).toBeUndefined();
    expect(dirOfKey({ keyCode: 38, key: 'ArrowUp' }, true)).toBe('up');
  });
  it('ignores everything else', () => {
    expect(dirOfKey({ keyCode: 13, key: 'Enter' })).toBeUndefined();
    expect(dirOfKey({ keyCode: 65, key: 'a' })).toBeUndefined();
  });
});

describe('isBackKey', () => {
  it('accepts every platform Back', () => {
    expect(isBackKey({ key: 'Escape', keyCode: 27 })).toBe(true);
    expect(isBackKey({ keyCode: 27 })).toBe(true);
    expect(isBackKey({ key: 'GoBack' })).toBe(true);
    expect(isBackKey({ key: 'BrowserBack' })).toBe(true);
    expect(isBackKey({ keyCode: 10009 })).toBe(true); // Tizen Return
    expect(isBackKey({ keyCode: 461 })).toBe(true); // webOS Back
    expect(isBackKey({ keyCode: 4, key: 'Unidentified' })).toBe(true); // Android KEYCODE_BACK forwarded raw
  });
  it('is not fooled by other keys', () => {
    expect(isBackKey({ keyCode: 4, key: 'x' })).toBe(false);
    expect(isBackKey({ key: 'Enter', keyCode: 13 })).toBe(false);
  });
  it('Backspace is Back outside a text field and a delete inside one', () => {
    expect(isBackKey({ key: 'Backspace', keyCode: 8, target: { tagName: 'DIV' } as unknown as EventTarget })).toBe(true);
    expect(isBackKey({ key: 'Backspace', keyCode: 8, target: { tagName: 'INPUT' } as unknown as EventTarget })).toBe(false);
  });
});

import { setToastAction, toastActionKey, toastActionPending } from '../../web/src/nav/toastKey';
describe('toast action key', () => {
  it('Menu-class keys run a toast action; arrows / OK do not', () => {
    expect(toastActionKey({ keyCode: 82 })).toBe(true); // Android MENU
    expect(toastActionKey({ key: 'ContextMenu' })).toBe(true);
    expect(toastActionKey({ keyCode: 93 })).toBe(true);
    expect(toastActionKey({ keyCode: 403 })).toBe(true); // Tizen red
    expect(toastActionKey({ key: 'Enter', keyCode: 13 })).toBe(false);
    expect(toastActionKey({ key: 'ArrowDown', keyCode: 40 })).toBe(false);
  });
  it('the pending flag follows the toast', () => {
    expect(toastActionPending()).toBe(false);
    setToastAction(() => undefined);
    expect(toastActionPending()).toBe(true);
    setToastAction(null);
    expect(toastActionPending()).toBe(false);
  });
});

import { isSelectKey } from '../../web/src/nav/keys';
describe('isSelectKey', () => {
  it('Enter 13 and raw DPAD_CENTER 23', () => {
    expect(isSelectKey({ key: 'Enter', keyCode: 13 })).toBe(true);
    expect(isSelectKey({ keyCode: 23 })).toBe(true);
    expect(isSelectKey({ keyCode: 23, key: 'Unidentified' })).toBe(true);
    expect(isSelectKey({ keyCode: 65, key: 'a' })).toBe(false);
    expect(isSelectKey({ keyCode: 32, key: ' ' })).toBe(false);
  });
});
