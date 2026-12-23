import { escapeLike, likeContains } from './like.util';

describe('escapeLike', () => {
  it('escapes the LIKE wildcards and the escape character itself', () => {
    expect(escapeLike('100% paper_co')).toBe('100\\% paper\\_co');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
    expect(likeContains('PO_1')).toBe('%PO\\_1%');
  });

  it('leaves ordinary text alone', () => {
    expect(likeContains('Foil Works')).toBe('%Foil Works%');
  });
});
