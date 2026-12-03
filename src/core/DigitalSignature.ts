import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';

export interface PDFSignatureInspection {
  id: string;
  fieldName: string;
  signerName: string;
  issuerName: string;
  reason: string;
  location: string;
  contactInfo: string;
  signingTime: string;
  subFilter: string;
  byteRange: [number, number, number, number] | null;
  coversWholeDocument: boolean;
  digestValid: boolean | null;
  certificateValidFrom?: string;
  certificateValidTo?: string;
  summaryStatus: 'verified' | 'modified' | 'unverified';
}

export interface LocalSigningIdentity {
  commonName: string;
  organization: string;
  certDer: Uint8Array;
  privateKey: CryptoKey;
  certPem: string;
  privateKeyPem: string;
}

export interface SignPDFOptions {
  identity: LocalSigningIdentity;
  reason?: string;
  location?: string;
  contactInfo?: string;
}

/* ---------------- Minimal ASN.1 / DER Reader & Writer ---------------- */

interface Asn1Node {
  tag: number;
  headerLen: number;
  contentStart: number;
  contentLen: number;
  end: number;
  children?: Asn1Node[];
}

function readAsn1(bytes: Uint8Array, offset = 0, limit = bytes.length): Asn1Node | null {
  if (offset + 2 > limit) return null;
  const tag = bytes[offset];
  const lenByte = bytes[offset + 1];
  let len = 0;
  let headerLen = 2;

  if (lenByte === 0x80) {
    // Indefinite length (BER) — find 0x00 0x00 terminator
    let cursor = offset + 2;
    const children: Asn1Node[] = [];
    while (cursor + 1 < limit) {
      if (bytes[cursor] === 0x00 && bytes[cursor + 1] === 0x00) {
        return { tag, headerLen: 2, contentStart: offset + 2, contentLen: cursor - (offset + 2), end: cursor + 2, children };
      }
      const child = readAsn1(bytes, cursor, limit);
      if (!child) return null;
      children.push(child);
      cursor = child.end;
    }
    return null;
  } else if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > limit) return null;
    headerLen = 2 + numOctets;
    for (let i = 0; i < numOctets; i++) {
      len = (len << 8) | bytes[offset + 2 + i];
    }
  }

  const contentStart = offset + headerLen;
  const end = contentStart + len;
  if (end > limit) return null;

  const constructed = (tag & 0x20) !== 0;
  let children: Asn1Node[] | undefined;
  if (constructed) {
    children = [];
    let cursor = contentStart;
    while (cursor < end) {
      const child = readAsn1(bytes, cursor, end);
      if (!child) break;
      children.push(child);
      cursor = child.end;
    }
  }
  return { tag, headerLen, contentStart, contentLen: len, end, children };
}

function decodeOid(bytes: Uint8Array, node: Asn1Node): string {
  if (node.contentLen < 1) return '';
  const first = bytes[node.contentStart];
  const parts: number[] = [Math.floor(first / 40), first % 40];
  let value = 0;
  for (let i = 1; i < node.contentLen; i++) {
    const b = bytes[node.contentStart + i];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

function decodeAsn1String(bytes: Uint8Array, node: Asn1Node): string {
  const slice = bytes.subarray(node.contentStart, node.end);
  if (node.tag === 0x1e) {
    // BMPString (UTF-16BE)
    let out = '';
    for (let i = 0; i + 1 < slice.length; i += 2) {
      out += String.fromCharCode((slice[i] << 8) | slice[i + 1]);
    }
    return out;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(slice);
}

function decodeAsn1Time(bytes: Uint8Array, node: Asn1Node): string {
  const raw = decodeAsn1String(bytes, node).trim();
  if (node.tag === 0x17 && raw.length >= 12) {
    const yy = Number(raw.slice(0, 2));
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return `${year}-${raw.slice(2, 4)}-${raw.slice(4, 6)} ${raw.slice(6, 8)}:${raw.slice(8, 10)} UTC`;
  }
  if (node.tag === 0x18 && raw.length >= 14) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)} ${raw.slice(8, 10)}:${raw.slice(10, 12)} UTC`;
  }
  return raw;
}

function parseDistinguishedName(bytes: Uint8Array, seq: Asn1Node): string {
  const parts: string[] = [];
  const labels: Record<string, string> = {
    '2.5.4.3': 'CN',
    '2.5.4.10': 'O',
    '2.5.4.11': 'OU',
    '2.5.4.6': 'C',
  };
  for (const rdn of seq.children ?? []) {
    for (const atv of rdn.children ?? []) {
      const oidNode = atv.children?.[0];
      const valNode = atv.children?.[1];
      if (!oidNode || !valNode || oidNode.tag !== 0x06) continue;
      const oid = decodeOid(bytes, oidNode);
      const label = labels[oid];
      if (label) parts.push(`${label}=${decodeAsn1String(bytes, valNode)}`);
    }
  }
  return parts.join(', ');
}

function extractCertInfoFromCms(cmsBytes: Uint8Array): {
  subject: string;
  issuer: string;
  validFrom?: string;
  validTo?: string;
  messageDigestHex?: string;
  digestAlg?: 'SHA-256' | 'SHA-1' | 'SHA-384' | 'SHA-512';
} {
  const root = readAsn1(cmsBytes, 0);
  if (!root?.children) return { subject: '', issuer: '' };

  let subject = '';
  let issuer = '';
  let validFrom: string | undefined;
  let validTo: string | undefined;
  let messageDigestHex: string | undefined;
  let digestAlg: 'SHA-256' | 'SHA-1' | 'SHA-384' | 'SHA-512' | undefined;

  const walk = (node: Asn1Node) => {
    // Detect messageDigest attribute (OID 1.2.840.113549.1.9.4)
    if (node.tag === 0x30 && node.children && node.children.length >= 2) {
      const first = node.children[0];
      if (first.tag === 0x06) {
        const oid = decodeOid(cmsBytes, first);
        if (oid === '1.2.840.113549.1.9.4') {
          const setNode = node.children[1];
          const octet = setNode.children?.[0];
          if (octet && octet.tag === 0x04) {
            const d = cmsBytes.subarray(octet.contentStart, octet.end);
            messageDigestHex = Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
            if (d.length === 32) digestAlg = 'SHA-256';
            else if (d.length === 20) digestAlg = 'SHA-1';
            else if (d.length === 48) digestAlg = 'SHA-384';
            else if (d.length === 64) digestAlg = 'SHA-512';
          }
        }
      }
    }
    // Detect [0] IMPLICIT CertificateSet inside SignedData
    if (node.tag === 0xa0 && node.children?.length && !subject) {
      const cert = node.children[0];
      const tbs = cert?.children?.[0];
      if (tbs?.tag === 0x30 && tbs.children && tbs.children.length >= 6) {
        const hasVersion = tbs.children[0].tag === 0xa0;
        const offset = hasVersion ? 1 : 0;
        const issuerNode = tbs.children[offset + 2];
        const validityNode = tbs.children[offset + 3];
        const subjectNode = tbs.children[offset + 4];
        if (issuerNode) issuer = parseDistinguishedName(cmsBytes, issuerNode);
        if (subjectNode) subject = parseDistinguishedName(cmsBytes, subjectNode);
        if (validityNode?.children && validityNode.children.length >= 2) {
          validFrom = decodeAsn1Time(cmsBytes, validityNode.children[0]);
          validTo = decodeAsn1Time(cmsBytes, validityNode.children[1]);
        }
      }
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return { subject, issuer, validFrom, validTo, messageDigestHex, digestAlg };
}

function decodePdfDate(raw: string): string {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(raw);
  if (!m) return raw;
  return `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'} ${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}`;
}

function pdfTextValue(dict: PDFDict, name: string): string {
  const val = dict.lookup(PDFName.of(name));
  if (val instanceof PDFString || val instanceof PDFHexString) return val.decodeText();
  if (val instanceof PDFName) return val.decodeText();
  return '';
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Inspects all digital signatures embedded in a PDF and verifies ByteRange coverage
 * and CMS messageDigest integrity locally using WebCrypto.
 */
export async function inspectPDFSignatures(data: ArrayBuffer): Promise<PDFSignatureInspection[]> {
  const rawBytes = new Uint8Array(data);
  const pdf = await PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
  const results: PDFSignatureInspection[] = [];
  const seen = new Set<PDFDict>();

  const inspectSigDict = async (sigDict: PDFDict, fieldName: string, idx: number) => {
    if (seen.has(sigDict)) return;
    seen.add(sigDict);

    const subFilter = pdfTextValue(sigDict, 'SubFilter');
    const name = pdfTextValue(sigDict, 'Name');
    const reason = pdfTextValue(sigDict, 'Reason');
    const location = pdfTextValue(sigDict, 'Location');
    const contactInfo = pdfTextValue(sigDict, 'ContactInfo');
    const signingTime = decodePdfDate(pdfTextValue(sigDict, 'M'));

    let byteRange: [number, number, number, number] | null = null;
    const brObj = sigDict.lookup(PDFName.of('ByteRange'));
    if (brObj instanceof PDFArray && brObj.size() === 4) {
      const nums = [0, 1, 2, 3].map(i => {
        const item = brObj.lookup(i);
        return item instanceof PDFNumber ? item.asNumber() : NaN;
      });
      if (nums.every(Number.isFinite)) {
        byteRange = [nums[0], nums[1], nums[2], nums[3]];
      }
    }

    const coversWholeDocument = !!byteRange
      && byteRange[0] === 0
      && byteRange[2] + byteRange[3] === rawBytes.byteLength
      && byteRange[1] > 0
      && byteRange[2] > byteRange[1];

    let cmsBytes: Uint8Array | null = null;
    const contentsObj = sigDict.lookup(PDFName.of('Contents'));
    if (contentsObj instanceof PDFHexString) {
      cmsBytes = hexToBytes(contentsObj.asString());
    } else if (contentsObj instanceof PDFString) {
      const str = contentsObj.asString();
      cmsBytes = Uint8Array.from(str, ch => ch.charCodeAt(0) & 0xff);
    }

    const certInfo = cmsBytes ? extractCertInfoFromCms(cmsBytes) : { subject: '', issuer: '' };

    let digestValid: boolean | null = null;
    if (byteRange && certInfo.messageDigestHex && certInfo.digestAlg && typeof crypto !== 'undefined' && crypto.subtle) {
      const [s1, l1, s2, l2] = byteRange;
      if (s1 >= 0 && l1 >= 0 && s2 >= s1 + l1 && s2 + l2 <= rawBytes.byteLength) {
        const signedBuffer = new Uint8Array(l1 + l2);
        signedBuffer.set(rawBytes.subarray(s1, s1 + l1), 0);
        signedBuffer.set(rawBytes.subarray(s2, s2 + l2), l1);
        const computed = new Uint8Array(await crypto.subtle.digest(certInfo.digestAlg, signedBuffer));
        digestValid = bytesToHex(computed) === certInfo.messageDigestHex;
      } else {
        digestValid = false;
      }
    }

    const summaryStatus: PDFSignatureInspection['summaryStatus'] =
      digestValid === true && coversWholeDocument ? 'verified'
        : digestValid === false ? 'modified'
          : 'unverified';

    results.push({
      id: `sig-inspect-${idx}`,
      fieldName: fieldName || `Signature ${idx + 1}`,
      signerName: certInfo.subject || name || 'Unknown signer',
      issuerName: certInfo.issuer || '',
      reason,
      location,
      contactInfo,
      signingTime,
      subFilter,
      byteRange,
      coversWholeDocument,
      digestValid,
      certificateValidFrom: certInfo.validFrom,
      certificateValidTo: certInfo.validTo,
      summaryStatus,
    });
  };

  let idx = 0;
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const type = obj.lookup(PDFName.of('Type'));
    const ft = obj.lookup(PDFName.of('FT'));
    if (ft === PDFName.of('Sig')) {
      const v = obj.lookup(PDFName.of('V'));
      if (v instanceof PDFDict) {
        await inspectSigDict(v, pdfTextValue(obj, 'T'), idx++);
      }
    } else if (type instanceof PDFName && ['Sig', 'DocTimeStamp'].includes(type.decodeText())) {
      await inspectSigDict(obj, '', idx++);
    }
  }

  return results;
}

/* ---------------- DER Encoding Helpers for Local PKI Signing ---------------- */

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function derLen(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const octets: number[] = [];
  let n = len;
  while (n > 0) {
    octets.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | octets.length, ...octets]);
}

function derTag(tag: number, ...contents: Uint8Array[]): Uint8Array {
  const body = concatBytes(...contents);
  return concatBytes(new Uint8Array([tag]), derLen(body.length), body);
}

const derSeq = (...items: Uint8Array[]) => derTag(0x30, ...items);
const derSet = (...items: Uint8Array[]) => derTag(0x31, ...items);
const derOctet = (bytes: Uint8Array) => derTag(0x04, bytes);
const derNull = () => new Uint8Array([0x05, 0x00]);
const derBitString = (bytes: Uint8Array) => derTag(0x03, new Uint8Array([0x00]), bytes);

function derInt(value: number | Uint8Array): Uint8Array {
  let bytes: Uint8Array;
  if (typeof value === 'number') {
    if (value === 0) bytes = new Uint8Array([0]);
    else {
      const arr: number[] = [];
      let n = value;
      while (n > 0) { arr.unshift(n & 0xff); n = Math.floor(n / 256); }
      bytes = new Uint8Array(arr);
    }
  } else {
    bytes = value;
  }
  if (bytes[0] & 0x80) bytes = concatBytes(new Uint8Array([0x00]), bytes);
  return derTag(0x02, bytes);
}

function derOid(oid: string): Uint8Array {
  const parts = oid.split('.').map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const encoded: number[] = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      encoded.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...encoded);
  }
  return derTag(0x06, new Uint8Array(out));
}

function derUtf8(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

function derUtcTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const s = `${String(date.getUTCFullYear()).slice(-2)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, new TextEncoder().encode(s));
}

function toPem(label: string, bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function fromPem(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  const binary = atob(body);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const OID_RSA_SHA256 = '1.2.840.113549.1.1.11';
const OID_RSA_ENCRYPTION = '1.2.840.113549.1.1.1';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_DATA = '1.2.840.113549.1.7.1';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';

function buildDistinguishedNameDer(cn: string, org: string): Uint8Array {
  const rdns: Uint8Array[] = [];
  if (org.trim()) rdns.push(derSet(derSeq(derOid('2.5.4.10'), derUtf8(org.trim()))));
  rdns.push(derSet(derSeq(derOid('2.5.4.3'), derUtf8(cn.trim() || 'PDF Editor User'))));
  return derSeq(...rdns);
}

/**
 * Generates a real self-signed X.509 v3 RSA-2048 SHA-256 certificate and private key locally via WebCrypto.
 */
export async function generateLocalSigningIdentity(commonName: string, organization = 'Local Self-Signed'): Promise<LocalSigningIdentity> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));

  const serial = new Uint8Array(8);
  crypto.getRandomValues(serial);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const now = new Date();
  const expires = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  const dn = buildDistinguishedNameDer(commonName, organization);
  const sigAlg = derSeq(derOid(OID_RSA_SHA256), derNull());

  const tbsCertificate = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(serial),
    sigAlg,
    dn, // issuer
    derSeq(derUtcTime(now), derUtcTime(expires)),
    dn, // subject
    spki,
  );

  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new Uint8Array(tbsCertificate)));
  const certDer = derSeq(tbsCertificate, sigAlg, derBitString(signature));

  return {
    commonName: commonName.trim() || 'PDF Editor User',
    organization: organization.trim(),
    certDer,
    privateKey: keyPair.privateKey,
    certPem: toPem('CERTIFICATE', certDer),
    privateKeyPem: toPem('PRIVATE KEY', pkcs8),
  };
}

/**
 * Imports a user-provided PEM X.509 certificate and PKCS#8 private key locally.
 */
export async function importPemSigningIdentity(certPem: string, privateKeyPem: string): Promise<LocalSigningIdentity> {
  const certDer = fromPem(certPem);
  const keyDer = fromPem(privateKeyPem);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    new Uint8Array(keyDer),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const certNode = readAsn1(certDer, 0);
  const tbs = certNode?.children?.[0];
  let subject = 'Imported Certificate';
  if (tbs?.children && tbs.children.length >= 5) {
    const offset = tbs.children[0].tag === 0xa0 ? 1 : 0;
    const subNode = tbs.children[offset + 4];
    if (subNode) subject = parseDistinguishedName(certDer, subNode) || subject;
  }
  return {
    commonName: subject,
    organization: '',
    certDer,
    privateKey,
    certPem,
    privateKeyPem,
  };
}

async function buildDetachedCmsSignature(
  digestBytes: Uint8Array,
  identity: LocalSigningIdentity,
  signingDate: Date,
): Promise<Uint8Array> {
  const certNode = readAsn1(identity.certDer, 0);
  const tbs = certNode?.children?.[0];
  if (!tbs?.children || tbs.children.length < 5) {
    throw new Error('Invalid X.509 certificate structure.');
  }
  const offset = tbs.children[0].tag === 0xa0 ? 1 : 0;
  const serialNode = tbs.children[offset];
  const issuerNode = tbs.children[offset + 2];
  const serialDer = identity.certDer.subarray(serialNode.contentStart - serialNode.headerLen, serialNode.end);
  const issuerDer = identity.certDer.subarray(issuerNode.contentStart - issuerNode.headerLen, issuerNode.end);

  const sha256Alg = derSeq(derOid(OID_SHA256), derNull());
  const rsaAlg = derSeq(derOid(OID_RSA_ENCRYPTION), derNull());

  const attrContentType = derSeq(derOid(OID_CONTENT_TYPE), derSet(derOid(OID_DATA)));
  const attrSigningTime = derSeq(derOid(OID_SIGNING_TIME), derSet(derUtcTime(signingDate)));
  const attrMessageDigest = derSeq(derOid(OID_MESSAGE_DIGEST), derSet(derOctet(digestBytes)));

  // For signing, signedAttrs must be DER-encoded as SET OF (tag 0x31)
  const signedAttrsForSigning = derSet(attrContentType, attrSigningTime, attrMessageDigest);
  const signature = new Uint8Array(await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    identity.privateKey,
    new Uint8Array(signedAttrsForSigning),
  ));

  // Inside SignerInfo, signedAttrs uses IMPLICIT [0] (tag 0xa0)
  const signedAttrsImplicit = derTag(0xa0, attrContentType, attrSigningTime, attrMessageDigest);

  const signerInfo = derSeq(
    derInt(1),
    derSeq(issuerDer, serialDer),
    sha256Alg,
    signedAttrsImplicit,
    rsaAlg,
    derOctet(signature),
  );

  const signedData = derSeq(
    derInt(1),
    derSet(sha256Alg),
    derSeq(derOid(OID_DATA)),
    derTag(0xa0, identity.certDer),
    derSet(signerInfo),
  );

  return derSeq(derOid(OID_SIGNED_DATA), derTag(0xa0, signedData));
}

function escapePdfLiteral(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function formatPdfDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

/**
 * Signs a PDF locally by embedding a standard Adobe.PPKLite / adbe.pkcs7.detached
 * CMS signature dictionary with accurate ByteRange and SHA-256 messageDigest.
 */
export async function signPDFDocument(data: ArrayBuffer, options: SignPDFOptions): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(data, { updateMetadata: false });
  const placeholderHexLen = 8192; // 4096 bytes capacity for CMS + X.509 cert
  const placeholderHex = '0'.repeat(placeholderHexLen);
  const now = new Date();

  const sigDict = pdf.context.obj({
    Type: PDFName.of('Sig'),
    Filter: PDFName.of('Adobe.PPKLite'),
    SubFilter: PDFName.of('adbe.pkcs7.detached'),
    ByteRange: [PDFNumber.of(0), PDFNumber.of(9999999999), PDFNumber.of(9999999999), PDFNumber.of(9999999999)],
    Contents: PDFHexString.of(placeholderHex),
    Name: PDFString.of(escapePdfLiteral(options.identity.commonName)),
    M: PDFString.of(formatPdfDate(now)),
    ...(options.reason ? { Reason: PDFString.of(escapePdfLiteral(options.reason)) } : {}),
    ...(options.location ? { Location: PDFString.of(escapePdfLiteral(options.location)) } : {}),
    ...(options.contactInfo ? { ContactInfo: PDFString.of(escapePdfLiteral(options.contactInfo)) } : {}),
  });
  const sigRef = pdf.context.register(sigDict);

  const firstPage = pdf.getPage(0);
  const widgetDict = pdf.context.obj({
    Type: PDFName.of('Annot'),
    Subtype: PDFName.of('Widget'),
    FT: PDFName.of('Sig'),
    T: PDFString.of(`Signature_${Date.now()}`),
    V: sigRef,
    Rect: [0, 0, 0, 0],
    F: 132,
    P: firstPage.ref,
  });
  const widgetRef = pdf.context.register(widgetDict);

  const existingAnnots = firstPage.node.Annots();
  if (existingAnnots) {
    existingAnnots.push(widgetRef);
  } else {
    firstPage.node.set(PDFName.of('Annots'), pdf.context.obj([widgetRef]));
  }

  let acroForm = pdf.catalog.lookup(PDFName.of('AcroForm'));
  if (!(acroForm instanceof PDFDict)) {
    acroForm = pdf.context.obj({ Fields: [widgetRef], SigFlags: 3 });
    pdf.catalog.set(PDFName.of('AcroForm'), pdf.context.register(acroForm));
  } else {
    acroForm.set(PDFName.of('SigFlags'), PDFNumber.of(3));
    const fields = acroForm.lookup(PDFName.of('Fields'));
    if (fields instanceof PDFArray) fields.push(widgetRef);
    else acroForm.set(PDFName.of('Fields'), pdf.context.obj([widgetRef]));
  }

  const saved = await pdf.save({ useObjectStreams: false });
  const latin1 = new TextDecoder('latin1').decode(saved);

  const contentsMarker = `<${placeholderHex}>`;
  const contentsIdx = latin1.indexOf(contentsMarker);
  if (contentsIdx === -1) throw new Error('Could not locate signature placeholder in PDF.');

  const byteRangePattern = /\/ByteRange\s*\[\s*0\s+9999999999\s+9999999999\s+9999999999\s*\]/;
  const brMatch = byteRangePattern.exec(latin1);
  if (!brMatch) throw new Error('Could not locate ByteRange placeholder in PDF.');

  const part1Start = 0;
  const part1Len = contentsIdx;
  const part2Start = contentsIdx + contentsMarker.length;
  const part2Len = saved.length - part2Start;

  const actualByteRange = `/ByteRange [0 ${part1Len} ${part2Start} ${part2Len}]`;
  if (actualByteRange.length > brMatch[0].length) {
    throw new Error('ByteRange string exceeded placeholder length.');
  }
  const paddedByteRange = actualByteRange.padEnd(brMatch[0].length, ' ');

  const patched = new Uint8Array(saved);
  const brBytes = new TextEncoder().encode(paddedByteRange);
  patched.set(brBytes, brMatch.index);

  const signedBytes = new Uint8Array(part1Len + part2Len);
  signedBytes.set(patched.subarray(part1Start, part1Start + part1Len), 0);
  signedBytes.set(patched.subarray(part2Start, part2Start + part2Len), part1Len);

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', signedBytes));
  const cmsDer = await buildDetachedCmsSignature(digest, options.identity, now);
  const cmsHex = bytesToHex(cmsDer);
  if (cmsHex.length > placeholderHexLen) {
    throw new Error('CMS signature exceeded placeholder buffer size.');
  }
  const paddedCmsHex = cmsHex.padEnd(placeholderHexLen, '0');
  const hexBytes = new TextEncoder().encode(paddedCmsHex);
  patched.set(hexBytes, contentsIdx + 1);

  return patched;
}
