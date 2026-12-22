/** Un segment JPEG : marqueur, longueur, contenu. */
function segment(marker: number, content: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([head, content]);
}

/**
 * Des octets qui ont la forme d'une photo sortie du canvas du téléphone : un
 * en-tête, une table, les dimensions, puis des données sans queue ni tête.
 *
 * `sof` choisit le procédé (C0 classique, C2 progressif) ; `null` l'omet.
 */
export function jpeg(
  fill: number,
  { size = 3_900, width = 96, height = 96, sof = 0xc0 }: { size?: number; width?: number; height?: number; sof?: number | null } = {},
): Buffer {
  const frame = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    segment(0xdb, Buffer.alloc(65, 1)),
    ...(sof === null ? [] : [segment(sof, frame)]),
    segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.alloc(size, fill),
    Buffer.from([0xff, 0xd9]),
  ]);
}
