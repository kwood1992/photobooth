'use strict';

// Pure Node XMP sidecar handling: no Electron imports so it can be used from
// node:test. fast-xml-parser is pure JS (no native module build step).

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { XMLBuilder, XMLParser, XMLValidator } = require('fast-xml-parser');

const DC_NS = 'http://purl.org/dc/elements/1.1/';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const CONSENT_KEYWORD = /^Consent=/i;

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
        <rdf:Seq>
          <rdf:li>${keyword}</rdf:li>
        </rdf:Seq>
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
  let primarySeq = null;
  for (const subject of subjects) {
    const seqTag = ['rdf:Seq', 'rdf:Bag'].find((tag) => findByTag([subject], tag).length > 0) || 'rdf:Seq';
    let seq = findByTag([subject], seqTag)[0];
    if (!seq) {
      seq = { [seqTag]: [] };
      subject['dc:subject'].push(seq);
    }
    seq[seqTag] = childrenOf(seq).filter((item) => {
      if (tagName(item) !== 'rdf:li') return true;
      return !CONSENT_KEYWORD.test(keywordText(item));
    });
    if (!primarySeq) primarySeq = seq;
  }
  primarySeq[tagName(primarySeq)].push(liNode(keyword));
}

function writeAtomic(filePath, contents) {
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, contents, 'utf8');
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

/**
 * Merge a `Consent=Yes|No` keyword into `<photoPath>.xmp`.
 * Returns the sidecar path, or null when consent is not a boolean.
 */
function writeConsentKeyword(photoPath, consent) {
  if (typeof consent !== 'boolean') return null;
  if (typeof photoPath !== 'string' || !photoPath.trim()) {
    throw new TypeError('photoPath must be a non-empty string');
  }

  const sidecarPath = `${photoPath}.xmp`;
  let raw;
  try {
    raw = fs.readFileSync(sidecarPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') raw = null;
    else throw err;
  }

  const keyword = `Consent=${consent ? 'Yes' : 'No'}`;
  if (raw != null) {
    const validation = XMLValidator.validate(raw);
    if (validation !== true) throw new Error(`Invalid XMP sidecar ${sidecarPath}: ${validation.err.msg}`);
  }

  const tree = parser.parse(raw == null ? templateXml(keyword) : raw);
  ensureSubject(tree, keyword);
  stripFormatting(tree);

  const serialized = `${builder.build(tree).trim()}\n`;
  writeAtomic(sidecarPath, serialized);
  return sidecarPath;
}

module.exports = { writeConsentKeyword };
