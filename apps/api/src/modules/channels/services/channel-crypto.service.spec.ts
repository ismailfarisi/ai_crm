import { ChannelCryptoService } from './channel-crypto.service';

describe('ChannelCryptoService', () => {
  let service: ChannelCryptoService;

  beforeEach(() => {
    service = new ChannelCryptoService('secret-key-32-characters-length!!');
  });

  it('should encrypt and decrypt credentials JSON cleanly', () => {
    const payload = { botToken: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11' };
    const encrypted = service.encrypt(payload);
    expect(encrypted).not.toContain('123456:ABC-DEF');

    const decrypted = service.decrypt(encrypted);
    expect(decrypted).toEqual(payload);
  });

  it('reads and re-encrypts what was saved under the default key', () => {
    const old = new ChannelCryptoService(
      'default-secret-key-at-least-32-chars-long!',
    );
    const saved = old.encrypt({ botToken: 't' });
    expect(service.decrypt(saved)).toEqual({ botToken: 't' });

    const fresh = service.reencrypt(saved)!;
    expect(service.decrypt(fresh)).toEqual({ botToken: 't' });
    expect(() => old.decrypt(fresh)).toThrow();
    expect(service.reencrypt(fresh)).toBeNull();
    expect(old.reencrypt(saved)).toBeNull();
  });

  it('refuses what was saved under another private key', () => {
    const other = new ChannelCryptoService('x'.repeat(40));
    expect(() => service.decrypt(other.encrypt({ a: 1 }))).toThrow();
  });
});
