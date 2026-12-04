import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/crop_exchange_identity.json';
import {
  cropIdentityKey, cropIdentityLabel, normalizeIdentityText, normalizeSupplierIdentity,
} from '../crops/exchangeIdentity';

describe('crop exchange identity (shared fixture)', () => {
  it.each(cases.text)('normalizes %j like the backend', (value, normalized) => {
    expect(normalizeIdentityText(value)).toBe(normalized);
  });

  it.each(cases.supplier)('normalizes the supplier %j like the backend', (value, normalized) => {
    expect(normalizeSupplierIdentity(value)).toBe(normalized);
  });

  it('keeps a general crop apart from its varieties and identical varieties of different crops apart', () => {
    expect(cropIdentityKey('Karotte', null)).toBe(cropIdentityKey(' karotte ', ''));
    expect(cropIdentityKey('Karotte', null)).not.toBe(cropIdentityKey('Karotte', 'Nantaise 2'));
    expect(cropIdentityKey('Karotte', 'Nantaise 2')).not.toBe(cropIdentityKey('Pastinake', 'Nantaise 2'));
    expect(cropIdentityLabel('Karotte', ' Nantaise 2 ')).toBe('Karotte – Nantaise 2');
    expect(cropIdentityLabel('Phacelia', null)).toBe('Phacelia');
  });
});
