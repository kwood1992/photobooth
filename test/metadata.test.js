'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { XMLValidator } = require('fast-xml-parser');
const { writeConsentKeyword } = require('../src/main/metadata');

const XMP_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');

function photoPath(t, filename = 'santa-01.jpg') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-metadata-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, filename);
}

function keywords(text) {
  return [...text.matchAll(/Consent=[^<"]*/g)].map((match) => match[0]);
}

function fakeJpeg() {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0x11, 0x22,
    0xff, 0xd9,
  ]);
}

function segment(marker, payload) {
  const bytes = Buffer.alloc(4 + payload.length);
  bytes[0] = 0xff;
  bytes[1] = marker;
  bytes.writeUInt16BE(payload.length + 2, 2);
  payload.copy(bytes, 4);
  return bytes;
}

function withSegment(jpeg, marker, payload) {
  return Buffer.concat([jpeg.subarray(0, 2), segment(marker, payload), jpeg.subarray(2)]);
}

function withXmpSegment(jpeg, xmp) {
  return withSegment(jpeg, 0xe1, Buffer.concat([XMP_HEADER, Buffer.from(xmp, 'utf8')]));
}

function embeddedXmp(jpeg) {
  const index = jpeg.indexOf(XMP_HEADER);
  if (index === -1) return null;
  const length = jpeg.readUInt16BE(index - 2);
  return jpeg.subarray(index + XMP_HEADER.length, index - 2 + length).toString('utf8');
}

test('writeConsentKeyword writes a standard sidecar and embeds XMP in a JPEG', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, fakeJpeg());

  const result = writeConsentKeyword(photo, true);
  assert.equal(result.sidecarPath, path.join(path.dirname(photo), 'santa-01.xmp'));
  assert.equal(fs.existsSync(`${photo}.xmp`), false);

  const sidecar = fs.readFileSync(result.sidecarPath, 'utf8');
  assert.equal(XMLValidator.validate(sidecar), true);
  assert.match(sidecar, /<\?xpacket begin="/);
  assert.match(sidecar, /xmlns:dc="http:\/\/purl\.org\/dc\/elements\/1\.1\/"/);
  assert.match(sidecar, /<dc:subject>\s*<rdf:Bag>\s*<rdf:li>Consent=Yes<\/rdf:li>/);
  assert.deepEqual(keywords(sidecar), ['Consent=Yes']);

  const jpeg = fs.readFileSync(photo);
  const xmp = embeddedXmp(jpeg);
  assert.ok(xmp, 'JPEG contains an XMP APP1 segment');
  assert.match(xmp, /<rdf:li>Consent=Yes<\/rdf:li>/);
  assert.equal(jpeg[0], 0xff);
  assert.equal(jpeg[1], 0xd8);
  assert.equal(jpeg[jpeg.length - 2], 0xff);
  assert.equal(jpeg[jpeg.length - 1], 0xd9);
  assert.equal(result.photoHash, crypto.createHash('sha256').update(jpeg).digest('hex'));
});

test('embedding XMP preserves EXIF and the compressed image scan', (t) => {
  const photo = photoPath(t);
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from([1, 2, 3, 4])]);
  const original = withSegment(fakeJpeg(), 0xe1, exif);
  fs.writeFileSync(photo, original);

  writeConsentKeyword(photo, true);
  const updated = fs.readFileSync(photo);
  assert.ok(updated.includes(exif), 'the EXIF APP1 payload is still present');
  // The bytes from SOS to EOI are copied verbatim.
  const scanStart = original.indexOf(Buffer.from([0xff, 0xda]));
  const updatedScanStart = updated.indexOf(Buffer.from([0xff, 0xda]));
  assert.deepEqual(updated.subarray(updatedScanStart), original.subarray(scanStart));
});

test('writing again replaces the embedded keyword without duplicating it', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, fakeJpeg());
  writeConsentKeyword(photo, true);
  writeConsentKeyword(photo, false);

  const sidecar = fs.readFileSync(path.join(path.dirname(photo), 'santa-01.xmp'), 'utf8');
  assert.equal(XMLValidator.validate(sidecar), true);
  assert.deepEqual(keywords(sidecar), ['Consent=No']);

  const xmp = embeddedXmp(fs.readFileSync(photo));
  assert.ok(xmp);
  assert.deepEqual(keywords(xmp), ['Consent=No']);
  assert.doesNotMatch(xmp, /Consent=Yes/);
});

test('merging preserves unrelated subjects and document attributes', (t) => {
  const photo = photoPath(t);
  const sidecarPath = path.join(path.dirname(photo), 'santa-01.xmp');
  fs.writeFileSync(sidecarPath, `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:subject>
        <rdf:Seq>
          <rdf:li>Consent=Yes</rdf:li>
          <rdf:li>Vacation 2026</rdf:li>
        </rdf:Seq>
      </dc:subject>
      <xmp:Rating>5</xmp:Rating>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`);

  writeConsentKeyword(photo, false);
  const sidecar = fs.readFileSync(sidecarPath, 'utf8');
  assert.equal(XMLValidator.validate(sidecar), true);
  assert.match(sidecar, /rdf:about=""/);
  assert.match(sidecar, /<xmp:Rating>5<\/xmp:Rating>/);
  assert.match(sidecar, /<rdf:li>Vacation 2026<\/rdf:li>/);
  assert.deepEqual(keywords(sidecar), ['Consent=No']);
});

test('merging preserves unrelated embedded JPEG subjects', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, withXmpSegment(fakeJpeg(), `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:subject>
        <rdf:Seq>
          <rdf:li>Consent=Yes</rdf:li>
          <rdf:li>Christmas 2026</rdf:li>
        </rdf:Seq>
      </dc:subject>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`));

  writeConsentKeyword(photo, false);
  const xmp = embeddedXmp(fs.readFileSync(photo));
  assert.ok(xmp);
  assert.match(xmp, /<rdf:li>Christmas 2026<\/rdf:li>/);
  assert.deepEqual(keywords(xmp), ['Consent=No']);
});

test('a legacy .jpg.xmp sidecar is read and moved to the standard name', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, fakeJpeg());
  fs.writeFileSync(`${photo}.xmp`, `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:subject>
        <rdf:Seq>
          <rdf:li>Legacy keyword</rdf:li>
        </rdf:Seq>
      </dc:subject>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`);

  const result = writeConsentKeyword(photo, true);
  const sidecar = fs.readFileSync(result.sidecarPath, 'utf8');
  assert.match(sidecar, /<rdf:li>Legacy keyword<\/rdf:li>/);
  assert.match(sidecar, /<rdf:li>Consent=Yes<\/rdf:li>/);
});

test('non-JPEG photos get a standard sidecar and keep their bytes', (t) => {
  const photo = photoPath(t, 'santa-01.png');
  const original = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  fs.writeFileSync(photo, original);

  const result = writeConsentKeyword(photo, true);
  assert.equal(result.sidecarPath, path.join(path.dirname(photo), 'santa-01.xmp'));
  assert.equal(result.photoHash, null);
  assert.deepEqual(fs.readFileSync(photo), original);
  assert.match(fs.readFileSync(result.sidecarPath, 'utf8'), /<rdf:li>Consent=Yes<\/rdf:li>/);
});

test('an unreadable JPEG still gets a sidecar', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, 'not really a jpeg');

  const result = writeConsentKeyword(photo, false);
  assert.equal(result.photoHash, null);
  assert.match(fs.readFileSync(result.sidecarPath, 'utf8'), /<rdf:li>Consent=No<\/rdf:li>/);
});

test('non-boolean consent is a no-op', (t) => {
  const photo = photoPath(t);
  assert.equal(writeConsentKeyword(photo, undefined), null);
  assert.equal(writeConsentKeyword(photo, 'yes'), null);
  assert.equal(fs.existsSync(path.join(path.dirname(photo), 'santa-01.xmp')), false);
});
