import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { unzipSync } from 'fflate';
import {
  exportAnnotationsToJSON,
  exportAnnotationsToMarkdown,
  exportAnnotationsToText,
  groupAnnotationsByPage,
} from '../../src/annotations/AnnotationExporter';
import type { Annotation } from '../../src/annotations/types';
import { compileSearchRegExp, findTextMatches } from '../../src/utils/textSearch';
import { SEARCH_REGEX_PRESETS } from '../../src/utils/searchActions';
import {
  deleteSavedSignature,
  listSavedSignatures,
  savedSignatureToPendingImage,
  saveSignatureToLibrary,
} from '../../src/utils/signatureLibrary';
import { parsePrintPageRange } from '../../src/core/PDFPrint';
import { computeVisualDiff, diffPageTexts } from '../../src/core/PDFCompare';
import { createPDFFromText, parseMarkdownBlocks } from '../../src/core/TextToPDF';
import {
  formatStructuredLinesAsHTML,
  formatStructuredLinesAsMarkdown,
  formatStructuredLinesAsText,
} from '../../src/core/DocumentTextExport';
import {
  computeBookletOrder,
  createNUpPDF,
  estimateSkewAngle,
  resizePDFPages,
  splitSpreadPages,
} from '../../src/core/PageLayoutTools';
import { useTabStore } from '../../src/store/tabStore';
import { runBatchProcess } from '../../src/core/BatchProcessor';
import {
  computeSmartGuides,
  formatMeasurementValue,
  measureDistancePt,
  measurePerimeterPt,
  measurePolygonAreaPt2,
  snapCoordinate,
} from '../../src/store/measurementStore';
import {
  generateLocalSigningIdentity,
  importPemSigningIdentity,
  inspectPDFSignatures,
  signPDFDocument,
} from '../../src/core/DigitalSignature';
import { isBundledOCRLanguage, SUPPORTED_OCR_LANGUAGES } from '../../src/ocr/types';

async function makeSamplePDF(pageSpecs: Array<[number, number]> = [[595, 842]]): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (const [w, h] of pageSpecs) {
    const page = doc.addPage([w, h]);
    page.drawText('Sample PDF text', { x: 40, y: h - 60, size: 14 });
  }
  const bytes = await doc.save();
  return new Uint8Array(bytes).buffer;
}

describe('Feature 1: AnnotationExporter', () => {
  const sample: Annotation[] = [
    {
      id: 'a1',
      type: 'highlight',
      pageNumber: 2,
      color: '#FFFF00',
      opacity: 0.5,
      quadPoints: [[0, 10, 50, 10, 0, 0, 50, 0]],
      selectedText: 'Important clause',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      modifiedAt: new Date('2026-01-01T00:00:00Z'),
    },
    {
      id: 'a2',
      type: 'sticky-note',
      pageNumber: 1,
      color: '#FFCC00',
      opacity: 1,
      position: { x: 10, y: 20 },
      iconType: 'comment',
      content: 'Check section 1',
      isOpen: false,
      author: 'Alice',
      replies: [{ id: 'r1', author: 'Bob', content: 'Verified', createdAt: new Date('2026-01-02T00:00:00Z') }],
      createdAt: new Date('2026-01-01T00:00:00Z'),
      modifiedAt: new Date('2026-01-01T00:00:00Z'),
    },
  ];

  it('groups annotations by ascending page number and exports Markdown, TXT, and JSON', () => {
    const groups = groupAnnotationsByPage(sample);
    expect(groups.map(g => g.pageNumber)).toEqual([1, 2]);

    const md = exportAnnotationsToMarkdown(sample, 'contract.pdf');
    expect(md).toContain('# Annotations — contract.pdf');
    expect(md).toContain('Check section 1');
    expect(md).toContain('**Bob**: Verified');
    expect(md).toContain('> Important clause');

    const txt = exportAnnotationsToText(sample, 'contract.pdf');
    expect(txt).toContain('=== Page 1 ===');
    expect(txt).toContain('-> Bob: Verified');

    const parsed = JSON.parse(exportAnnotationsToJSON(sample, 'contract.pdf'));
    expect(parsed.count).toBe(2);
    expect(parsed.annotations[1].replies[0].content).toBe('Verified');
  });
});

describe('Feature 2: Regex search & PII presets', () => {
  it('supports regex matching, rejects invalid syntax, and avoids infinite loops on zero-length matches', () => {
    const text = 'Contact alice@example.com or call 138-1234-5678';
    const emailPreset = SEARCH_REGEX_PRESETS.find(p => p.id === 'email')!;
    const matches = findTextMatches(text, emailPreset.pattern, { caseSensitive: false, wholeWord: false, regex: true });
    expect(matches).toHaveLength(1);
    expect(text.slice(matches[0].start, matches[0].end)).toBe('alice@example.com');

    const bad = compileSearchRegExp('[unclosed', { caseSensitive: false, wholeWord: false, regex: true });
    expect(bad.expression).toBeNull();
    expect(bad.error).toBeTruthy();

    // Zero-length regex must not hang
    const zero = findTextMatches('abc', '(?=a)', { caseSensitive: false, wholeWord: false, regex: true });
    expect(zero).toEqual([]);
  });
});

describe('Feature 3: Saved signature library', () => {
  it('saves, lists, converts, and deletes signatures', async () => {
    const saved = await saveSignatureToLibrary({
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
      filename: 'alice.png',
      originalWidth: 200,
      originalHeight: 80,
      mimeType: 'image/png',
      fileSize: 100,
    }, 'typed', 'Alice');

    const all = await listSavedSignatures();
    expect(all.some(item => item.id === saved.id)).toBe(true);
    expect(savedSignatureToPendingImage(saved).originalWidth).toBe(200);

    await deleteSavedSignature(saved.id);
    const after = await listSavedSignatures();
    expect(after.some(item => item.id === saved.id)).toBe(false);
  });
});

describe('Feature 4: Print page range parser', () => {
  it('parses ranges, sorts/deduplicates, and throws on out-of-range input', () => {
    expect(parsePrintPageRange('3-5, 1, 4', 6)).toEqual([1, 3, 4, 5]);
    expect(parsePrintPageRange('', 3)).toEqual([1, 2, 3]);
    expect(() => parsePrintPageRange('1-9', 5)).toThrow();
    expect(() => parsePrintPageRange('abc', 5)).toThrow();
  });
});

describe('Feature 5: PDFCompare text & visual diff', () => {
  it('computes word/CJK text diff and pixel-level visual diff', () => {
    const same = diffPageTexts('Hello 世界', 'Hello 世界');
    expect(same.hasChanges).toBe(false);

    const changed = diffPageTexts('Hello old world', 'Hello new world');
    expect(changed.hasChanges).toBe(true);
    expect(changed.addedWords).toBe(1);
    expect(changed.removedWords).toBe(1);

    const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
    const blackFirst = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    const visual = computeVisualDiff(white, 2, 1, blackFirst, 2, 1);
    expect(visual.diffPixels).toBe(1);
    expect(visual.diffRatio).toBeCloseTo(0.5);
  });
});

describe('Feature 6: Text/Markdown <-> PDF conversion', () => {
  it('parses markdown blocks, generates a PDF, and formats structured exports', async () => {
    const blocks = parseMarkdownBlocks('# Title\n\n- Item 1\n```\ncode\n```', 'markdown');
    expect(blocks.map(b => b.kind)).toEqual(['h1', 'paragraph', 'bullet', 'code']);

    const bytes = await createPDFFromText('# Report\n\nHello world from Markdown.', {
      pageSize: 'a4',
      mode: 'markdown',
      title: 'Report',
    });
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBe(1);

    const pages = [{
      pageNumber: 1,
      lines: [
        { text: 'Main Heading', maxSize: 22, boldRatio: 1, spans: [] },
        { text: 'Body paragraph text', maxSize: 12, boldRatio: 0, spans: [] },
      ],
    }];
    expect(formatStructuredLinesAsMarkdown(pages)).toContain('# Main Heading');
    expect(formatStructuredLinesAsHTML(pages, 'Doc')).toContain('<h1>Main Heading</h1>');
    expect(formatStructuredLinesAsText(pages)).toContain('Body paragraph text');
  });
});

describe('Feature 7: PageLayoutTools', () => {
  it('resizes pages to A4, creates N-up & booklet order, splits spreads, and estimates skew', async () => {
    const sample = await makeSamplePDF([[300, 400], [1000, 500]]);
    const resized = await resizePDFPages(sample, { preset: 'a4', orientation: 'portrait', fit: 'contain' });
    const resizedDoc = await PDFDocument.load(resized);
    expect(Math.round(resizedDoc.getPage(0).getWidth())).toBe(595);

    expect(computeBookletOrder(4)).toEqual([4, 1, 2, 3]);
    const fourUp = await createNUpPDF(sample, { pagesPerSheet: 2, sheetPreset: 'a4', orientation: 'landscape' });
    const nupDoc = await PDFDocument.load(fourUp);
    expect(nupDoc.getPageCount()).toBe(1);

    const split = await splitSpreadPages(sample, { direction: 'vertical', onlyWidePages: true });
    const splitDoc = await PDFDocument.load(split);
    // Page 1 (300x400) stays 1 page, Page 2 (1000x500) splits into 2 => total 3
    expect(splitDoc.getPageCount()).toBe(3);

    const blank = new Uint8Array(64 * 64).fill(255);
    expect(estimateSkewAngle(blank, 64, 64)).toBe(0);
  });
});

describe('Feature 9: Multi-document tabStore', () => {
  it('manages multiple tabs and switches active tab on close', () => {
    useTabStore.getState().clearTabs();
    const t1 = useTabStore.getState().openOrFocusTab({
      fileName: 'a.pdf', data: new ArrayBuffer(4), session: {}, isDirty: false,
    });
    const t2 = useTabStore.getState().openOrFocusTab({
      fileName: 'b.pdf', data: new ArrayBuffer(4), session: {}, isDirty: true,
    });
    expect(useTabStore.getState().tabs).toHaveLength(2);
    expect(useTabStore.getState().activeTabId).toBe(t2);

    const fallback = useTabStore.getState().removeTab(t2);
    expect(fallback?.id).toBe(t1);
    expect(useTabStore.getState().activeTabId).toBe(t1);
    useTabStore.getState().clearTabs();
  });
});

describe('Feature 10: BatchProcessor', () => {
  it('merges and watermarks multiple PDFs into a valid ZIP archive', async () => {
    const buf1 = await makeSamplePDF();
    const buf2 = await makeSamplePDF();
    const f1 = new File([buf1], 'first.pdf', { type: 'application/pdf' });
    const f2 = new File([buf2], 'second.pdf', { type: 'application/pdf' });

    const merged = await runBatchProcess([f1, f2], { operation: 'merge' });
    expect(merged.singlePdf?.name).toBe('merged-batch.pdf');
    const mergedDoc = await PDFDocument.load(merged.singlePdf!.bytes);
    expect(mergedDoc.getPageCount()).toBe(2);

    const watermarked = await runBatchProcess([f1, f2], { operation: 'watermark', watermarkText: 'DRAFT' });
    const files = unzipSync(watermarked.zipBytes);
    expect(Object.keys(files).sort()).toEqual(['first-watermarked.pdf', 'second-watermarked.pdf']);
  });
});

describe('Feature 12: Measurement geometry & smart guides', () => {
  it('computes distance, perimeter, polygon area, scaling, grid snap, and smart guides', () => {
    expect(measureDistancePt({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(measurePerimeterPt([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe(20);
    expect(measurePolygonAreaPt2([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }])).toBe(50);

    // 72 pt = 1 inch; at 1:10 scale -> 10.00 in
    expect(formatMeasurementValue({ kind: 'distance', points: [{ x: 0, y: 0 }, { x: 72, y: 0 }] }, 'in', 10)).toBe('10.00 in');
    expect(snapCoordinate(23, 10, true)).toBe(20);
    expect(snapCoordinate(23, 10, false)).toBe(23);

    const snap = computeSmartGuides(
      { x: 98, y: 40, width: 50, height: 20 },
      [{ x: 100, y: 100, width: 50, height: 20 }],
      595,
      842,
      5,
    );
    expect(snap.snappedX).toBe(100);
    expect(snap.guides.some(g => g.orientation === 'vertical' && g.position === 100)).toBe(true);
  });
});

describe('Feature 13: DigitalSignature PKI signing & verification', () => {
  it('generates X.509 cert, signs PDF, verifies integrity, and detects tampering', async () => {
    const sample = await makeSamplePDF();
    const identity = await generateLocalSigningIdentity('Alice Tester', 'Test Org');
    expect(identity.certPem).toContain('BEGIN CERTIFICATE');
    expect(identity.privateKeyPem).toContain('BEGIN PRIVATE KEY');

    // Also test PEM import round-trip
    const reimported = await importPemSigningIdentity(identity.certPem, identity.privateKeyPem);
    expect(reimported.commonName).toContain('Alice Tester');

    const signed = await signPDFDocument(sample, {
      identity: reimported,
      reason: 'Unit test approval',
      location: 'Local',
    });

    const verified = await inspectPDFSignatures(new Uint8Array(signed).buffer);
    expect(verified).toHaveLength(1);
    expect(verified[0].summaryStatus).toBe('verified');
    expect(verified[0].digestValid).toBe(true);
    expect(verified[0].coversWholeDocument).toBe(true);
    expect(verified[0].reason).toBe('Unit test approval');

    // Tamper with a byte outside /Contents and verify detection
    const tampered = new Uint8Array(signed);
    tampered[10] = tampered[10] ^ 0xff;
    const afterTamper = await inspectPDFSignatures(tampered.buffer);
    expect(afterTamper[0].digestValid).toBe(false);
    expect(afterTamper[0].summaryStatus).toBe('modified');
  });
});

describe('Feature 14: Extended OCR languages', () => {
  it('distinguishes bundled local languages from on-demand downloadable languages', () => {
    expect(isBundledOCRLanguage('eng')).toBe(true);
    expect(isBundledOCRLanguage('chi_sim+eng')).toBe(true);
    expect(isBundledOCRLanguage('jpn+eng')).toBe(false);
    expect(SUPPORTED_OCR_LANGUAGES).toContain('chi_tra+eng');
    expect(SUPPORTED_OCR_LANGUAGES).toContain('jpn+eng');
  });
});
