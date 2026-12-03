'use strict';

// Pure Node XMP handling: no Electron imports so it can be used from node:test.
// fast-xml-parser is pure JS (no native module build step).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { randomUUID } = crypto;
const { XMLBuilder, XMLParser, XMLValidator } = require('fast-xml-parser');

const DC_NS = 'http://purl.org/dc/elements/1.1/';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const CONSENT_KEYWORD = /^Consent=/i;
const XMP_APP1_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');

// Keep whitespace inside text values, but drop formatting-only nodes so the
// rebuilt packet is readable. Attribute order and namespaces survive.
const PARSER_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  preserveOrder: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
};
const BUILDER_OPTIONS = { ...PARSER_OPTIONS, format: true, indentBy: '  ' };
const parser = new XMLParser(PARSER_OPTIONS);
const builder = new XMLBuilder(BUILDER_OPTIONS);

function templateXml(keyword) {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="${RDF_NS}">
    <rdf:Description rdf:about="" xmlns:dc="${DC_NS}">
      <dc:subject>
        <rdf:Bag>
          <rdf:li>${keyword}</rdf:li>
        </rdf:Bag>
      </dc:subject>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}

function tagName(node) {
  return Object.keys(node).find((key) => key !== ':@' && key !== '#text') || null;
}

function childrenOf(node) {
  const tag = tagName(node);
  return tag ? node[tag] : null;
}

// Ordered-tree walk: only recurse into element arrays, never attributes.
function findByTag(nodes, tag, found = []) {
  if (!Array.isArray(nodes)) return found;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (tagName(node) === tag) found.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key !== ':@' && key !== '#text') findByTag(value, tag, found);
    }
  }
  return found;
}

function keywordText(node) {
  const parts = childrenOf(node);
  const text = Array.isArray(parts)
    ? parts.map((part) => (part && typeof part['#text'] === 'string' ? part['#text'] : '')).join('')
    : '';
  // Also cover attribute-style keywords such as rdf:resource="Consent=Yes".
  const attributes = node[':@'] ? Object.values(node[':@']).join(' ') : '';
  return `${text} ${attributes}`.trim();
}

function liNode(keyword) {
  return { 'rdf:li': [{ '#text': keyword }] };
}

function stripFormatting(nodes) {
  if (!Array.isArray(nodes)) return;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index];
    if (!node || typeof node !== 'object') {
      nodes.splice(index, 1);
      continue;
    }
    if (typeof node['#text'] === 'string' && node['#text'].trim() === '') {
      nodes.splice(index, 1);
      continue;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== ':@' && key !== '#text') stripFormatting(value);
    }
  }
}

function ensureSubject(tree, keyword) {
  const [packet] = findByTag(tree, 'x:xmpmeta');
  if (!packet) throw new Error('Sidecar is not an XMP packet');

  let descriptions = findByTag([packet], 'rdf:Description');
  if (descriptions.length === 0) {
    let [rdf] = findByTag([packet], 'rdf:RDF');
    if (!rdf) {
      rdf = { 'rdf:RDF': [], ':@': { '@_xmlns:rdf': RDF_NS } };
      packet['x:xmpmeta'].push(rdf);
    }
    const description = {
      'rdf:Description': [],
      ':@': { '@_rdf:about': '', '@_xmlns:dc': DC_NS },
    };
    rdf['rdf:RDF'].push(description);
    descriptions = [description];
  }

  let subjects = findByTag(descriptions, 'dc:subject');
  if (subjects.length === 0) {
    const subject = { 'dc:subject': [] };
    descriptions[0]['rdf:Description'].push(subject);
    subjects = [subject];
  }

  // Clear stale consent keywords from every subject, then write exactly one
  // into the first one; other applications' keywords are left untouched.
  // `dc:subject` is an unordered Bag in the XMP spec, but existing Seq
  // containers are preserved rather than rewritten.
  let primaryList = null;
  for (const subject of subjects) {
    const listTag = ['rdf:Bag', 'rdf:Seq'].find((tag) => findByTag([subject], tag).length > 0) || 'rdf:Bag';
    let list = findByTag([subject], listTag)[0];
    if (!list) {
      list = { [listTag]: [] };
      subject['dc:subject'].push(list);
    }
    list[listTag] = childrenOf(list).filter((item) => {
      if (tagName(item) !== 'rdf:li') return true;
      return !CONSENT_KEYWORD.test(keywordText(item));
    });
    if (!primaryList) primaryList = list;
  }
  primaryList[tagName(primaryList)].push(liNode(keyword));
}

// Adobe and Lightroom look for `photo.xmp` next to `photo.jpg`, not
// `photo.jpg.xmp`. Keep reading the old name so existing sidecars are not lost.
function sidecarPathFor(photoPath) {
  const parsed = path.parse(photoPath);
  return path.join(parsed.dir, `${parsed.name}.xmp`);
}

function readTextIfPresent(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function readSidecar(photoPath) {
  const primary = sidecarPathFor(photoPath);
  const primaryRaw = readTextIfPresent(primary);
  if (primaryRaw != null) return { path: primary, raw: primaryRaw };

  const legacy = `${photoPath}.xmp`;
  if (legacy !== primary) {
    const legacyRaw = readTextIfPresent(legacy);
    if (legacyRaw != null) return { path: primary, raw: legacyRaw };
  }
  return { path: primary, raw: null };
}

function writeAtomic(filePath, contents) {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, contents, typeof contents === 'string' ? 'utf8' : undefined);
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tempPath);
    } catch (cleanupErr) {
      // Best effort cleanup; the original error is the useful one.
    }
    throw err;
  }
  return filePath;
}

function isJpegPath(filePath) {
  return /\.jpe?g$/i.test(filePath);
}

// Walk JPEG markers up to the image scan. Each returned segment includes the
// original bytes so unrelated APPn/EXIF/ICC data can be copied verbatim.
function parseJpeg(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error('Not a JPEG file');
  }

  const segments = [];
  let offset = 2;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer[offset] !== 0xff) throw new Error('Malformed JPEG marker');
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) throw new Error('Truncated JPEG marker');
    const marker = buffer[offset];
    offset += 1;

    if (marker === 0xda || marker === 0xd9) {
      return { segments, scanOffset: start };
    }

    // TEM and restart markers have no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segments.push({ marker, start, end: offset });
      continue;
    }

    if (offset + 2 > buffer.length) throw new Error('Truncated JPEG segment');
    const length = buffer.readUInt16BE(offset);
    const end = offset + length;
    if (length < 2 || end > buffer.length) throw new Error('Malformed JPEG segment length');
    segments.push({
      marker,
      start,
      end,
      payload: buffer.subarray(offset + 2, end),
    });
    offset = end;
  }
  return { segments, scanOffset: buffer.length };
}

function isXmpSegment(segment) {
  return Boolean(
    segment
    && segment.marker === 0xe1
    && segment.payload
    && segment.payload.length >= XMP_APP1_HEADER.length
    && segment.payload.subarray(0, XMP_APP1_HEADER.length).equals(XMP_APP1_HEADER),
  );
}

function readEmbeddedXmp(buffer) {
  const { segments } = parseJpeg(buffer);
  const segment = segments.find(isXmpSegment);
  return segment
    ? segment.payload.subarray(XMP_APP1_HEADER.length).toString('utf8')
    : null;
}

function xmpApp1Segment(xmp) {
  const payload = Buffer.concat([XMP_APP1_HEADER, Buffer.from(xmp, 'utf8')]);
  const length = payload.length + 2;
  if (length > 0xffff) throw new Error('XMP packet is too large for a JPEG APP1 segment');
  const segment = Buffer.alloc(4 + payload.length);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(length, 2);
  payload.copy(segment, 4);
  return segment;
}

// Insert/replace the XMP APP1 segment while preserving every other JPEG
// segment and the compressed image scan byte-for-byte.
function embedXmpInJpeg(buffer, xmp) {
  const { segments, scanOffset } = parseJpeg(buffer);
  const replacement = xmpApp1Segment(xmp);

  const chunks = [Buffer.from([0xff, 0xd8])];

  // XMP belongs in the leading APP0/APP1 run next to EXIF. Copy that run
  // without any old XMP packet, then add the replacement. This also handles a
  // JPEG whose only APP1 segment is the previous XMP packet.
  let index = 0;
  while (index < segments.length) {
    const segment = segments[index];
    if (segment.marker !== 0xe0 && segment.marker !== 0xe1) break;
    if (!isXmpSegment(segment)) {
      chunks.push(buffer.subarray(segment.start, segment.end));
    }
    index += 1;
  }
  chunks.push(replacement);

  // Drop any stray XMP segment that appeared after the leading run.
  for (; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!isXmpSegment(segment)) {
      chunks.push(buffer.subarray(segment.start, segment.end));
    }
  }
  chunks.push(buffer.subarray(scanOffset));
  return Buffer.concat(chunks);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Merge a `Consent=Yes|No` keyword into the photo's XMP metadata.
 *
 * JPEGs also get an embedded XMP APP1 segment because Lightroom ignores XMP
 * sidecars for JPEG files. Other formats keep the conventional `photo.xmp`
 * sidecar. Returns the sidecar path plus the new photo hash when the JPEG was
 * rewritten, or null when consent is not a boolean.
 */
function writeConsentKeyword(photoPath, consent) {
  if (typeof consent !== 'boolean') return null;
  if (typeof photoPath !== 'string' || !photoPath.trim()) {
    throw new TypeError('photoPath must be a non-empty string');
  }

  const keyword = `Consent=${consent ? 'Yes' : 'No'}`;
  let jpeg = null;
  let embedded = null;
  if (isJpegPath(photoPath)) {
    try {
      jpeg = fs.readFileSync(photoPath);
      embedded = readEmbeddedXmp(jpeg);
    } catch (err) {
      // Keep writing the sidecar even if the image itself is not a usable JPEG.
      jpeg = null;
      embedded = null;
    }
  }

  const sidecar = readSidecar(photoPath);
  const raw = embedded ?? sidecar.raw;
  if (raw != null) {
    const validation = XMLValidator.validate(raw);
    if (validation !== true) throw new Error(`Invalid XMP metadata in ${photoPath}: ${validation.err.msg}`);
  }

  const tree = parser.parse(raw == null ? templateXml(keyword) : raw);
  ensureSubject(tree, keyword);
  stripFormatting(tree);

  const serialized = `${builder.build(tree).trim()}\n`;
  writeAtomic(sidecar.path, serialized);

  let photoHash = null;
  if (jpeg) {
    const updated = embedXmpInJpeg(jpeg, serialized);
    writeAtomic(photoPath, updated);
    photoHash = sha256(updated);
  }

  return { sidecarPath: sidecar.path, photoHash };
}

module.exports = { writeConsentKeyword };
