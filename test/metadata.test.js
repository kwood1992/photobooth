'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { XMLValidator } = require('fast-xml-parser');
const { writeConsentKeyword } = require('../src/main/metadata');

function photoPath(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photobooth-metadata-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'santa-01.jpg');
}

function keywords(sidecar) {
  return [...sidecar.matchAll(/Consent=[^<"]*/g)].map((match) => match[0]);
}

test('writeConsentKeyword creates a valid XMP sidecar with Consent=Yes', (t) => {
  const photo = photoPath(t);
  fs.writeFileSync(photo, 'not actually a jpeg');

  const result = writeConsentKeyword(photo, true);
  assert.equal(result, `${photo}.xmp`);
  const sidecar = fs.readFileSync(`${photo}.xmp`, 'utf8');
  assert.equal(XMLValidator.validate(sidecar), true);
  assert.match(sidecar, /<\?xpacket begin="/);
  assert.match(sidecar, /xmlns:dc="http:\/\/purl\.org\/dc\/elements\/1\.1\/"/);
  assert.match(sidecar, /<dc:subject>\s*<rdf:Seq>\s*<rdf:li>Consent=Yes<\/rdf:li>/);
  assert.deepEqual(keywords(sidecar), ['Consent=Yes']);
  assert.equal(fs.existsSync(`${photo}.xmp.${process.pid}.tmp`), false);
});

test('writing again replaces the keyword without duplicating it', (t) => {
  const photo = photoPath(t);
  writeConsentKeyword(photo, true);
  writeConsentKeyword(photo, false);

  const sidecar = fs.readFileSync(`${photo}.xmp`, 'utf8');
  assert.equal(XMLValidator.validate(sidecar), true);
  assert.deepEqual(keywords(sidecar), ['Consent=No']);
  assert.doesNotMatch(sidecar, /Consent=Yes/);
});

test('merging preserves unrelated subjects and document attributes', (t) => {
  const photo = photoPath(t);
  const sidecarPath = `${photo}.xmp`;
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

test('non-boolean consent is a no-op', (t) => {
  const photo = photoPath(t);
  assert.equal(writeConsentKeyword(photo, undefined), null);
  assert.equal(writeConsentKeyword(photo, 'yes'), null);
  assert.equal(fs.existsSync(`${photo}.xmp`), false);
});
