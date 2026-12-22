/**
 * Multer options for uploads whose file name is kept. Browsers send the name
 * as raw UTF-8 bytes; multer decodes it as latin1 unless told otherwise, so
 * "عرض.pdf" or "Quote – final.pdf" was stored as mojibake.
 */
export const UTF8_FILENAME_UPLOAD = { defParamCharset: 'utf8' } as const;

/**
 * A `Content-Disposition: attachment` value for any file name.
 *
 * A header value must be Latin-1, and Node throws ERR_INVALID_CHAR (a 500) on
 * anything else, such as Arabic or an en dash. So the plain `filename=` gets an
 * ASCII stand-in, and the real name goes in `filename*` (RFC 6266 / 5987),
 * which every current browser prefers.
 */
export function attachmentDisposition(filename: string): string {
  const fallback =
    filename
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\]/g, '')
      .trim() || 'download';
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
