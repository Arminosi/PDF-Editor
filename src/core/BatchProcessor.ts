import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { mergePDFs } from './PDFManipulator';
import { optimizePDF } from './PDFOptimizer';
import { encryptPDF, ALL_PDF_PERMISSIONS } from './PDFEncryption';
import { applyPageDecorations } from './PageDecorations';
import { exportPDFPages } from './PageExport';
import { recognizePDF } from '../ocr/recognizePDF';
import type { OCRLanguage } from '../ocr/types';

export type BatchOperationType = 'compress' | 'watermark' | 'encrypt' | 'to-images' | 'ocr' | 'merge';

export interface BatchJobConfig {
  operation: BatchOperationType;
  watermarkText?: string;
  watermarkOpacity?: number;
  userPassword?: string;
  ownerPassword?: string;
  imageFormat?: 'png' | 'jpeg';
  imageDpi?: number;
  ocrLanguage?: OCRLanguage;
}

export interface BatchFileResult {
  fileName: string;
  status: 'pending' | 'running' | 'done' | 'error';
  outputNames: string[];
  error?: string;
}

export interface BatchProgressUpdate {
  completed: number;
  total: number;
  currentFile: string;
  results: BatchFileResult[];
}

function baseName(fileName: string): string {
  return fileName.replace(/\.pdf$/i, '') || 'document';
}

function uniqueEntryName(used: Set<string>, desired: string): string {
  if (!used.has(desired)) {
    used.add(desired);
    return desired;
  }
  const dot = desired.lastIndexOf('.');
  const stem = dot > 0 ? desired.slice(0, dot) : desired;
  const ext = dot > 0 ? desired.slice(dot) : '';
  let n = 2;
  while (used.has(`${stem}-${n}${ext}`)) n++;
  const candidate = `${stem}-${n}${ext}`;
  used.add(candidate);
  return candidate;
}

export async function runBatchProcess(
  files: File[],
  config: BatchJobConfig,
  options: { signal?: AbortSignal; onProgress?: (update: BatchProgressUpdate) => void } = {},
): Promise<{ zipBytes: Uint8Array; singlePdf?: { name: string; bytes: Uint8Array }; results: BatchFileResult[] }> {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  if (!files.length) throw new Error('Select at least one PDF file to process.');

  const results: BatchFileResult[] = files.map(file => ({
    fileName: file.name,
    status: 'pending',
    outputNames: [],
  }));

  if (config.operation === 'merge') {
    const buffers: ArrayBuffer[] = [];
    for (let i = 0; i < files.length; i++) {
      signal?.throwIfAborted();
      results[i].status = 'running';
      onProgress?.({ completed: i, total: files.length, currentFile: files[i].name, results: [...results] });
      buffers.push(await files[i].arrayBuffer());
      results[i].status = 'done';
      results[i].outputNames = ['merged-batch.pdf'];
    }
    const merged = await mergePDFs(buffers);
    onProgress?.({ completed: files.length, total: files.length, currentFile: '', results: [...results] });
    const zipBytes = zipSync({ 'merged-batch.pdf': merged }, { level: 0 });
    return { zipBytes, singlePdf: { name: 'merged-batch.pdf', bytes: merged }, results };
  }

  const zipEntries: Record<string, Uint8Array> = {};
  const usedNames = new Set<string>();

  for (let i = 0; i < files.length; i++) {
    signal?.throwIfAborted();
    const file = files[i];
    results[i].status = 'running';
    onProgress?.({ completed: i, total: files.length, currentFile: file.name, results: [...results] });

    try {
      const buffer = await file.arrayBuffer();
      signal?.throwIfAborted();
      const stem = baseName(file.name);

      if (config.operation === 'compress') {
        const optimized = await optimizePDF(buffer, {
          mode: 'images',
          dpi: 150,
          quality: 78,
        }, { signal });
        const outName = uniqueEntryName(usedNames, `${stem}-compressed.pdf`);
        zipEntries[outName] = optimized.data;
        results[i].outputNames.push(outName);
      } else if (config.operation === 'watermark') {
        const text = (config.watermarkText ?? 'CONFIDENTIAL').trim() || 'CONFIDENTIAL';
        const loaded = await PDFDocument.load(buffer);
        const pageNumbers = Array.from({ length: loaded.getPageCount() }, (_, idx) => idx + 1);
        const stamped = await applyPageDecorations(buffer, [{
          type: 'create',
          definition: {
            kind: 'watermark',
            name: 'Batch watermark',
            pages: pageNumbers,
            opacity: config.watermarkOpacity ?? 0.25,
            angle: -35,
            position: { anchor: 'center', offsetX: 0, offsetY: 0 },
            layer: 'foreground',
            content: {
              type: 'text',
              text,
              fontFamily: 'Helvetica',
              fontSize: 48,
              color: '#60646c',
            },
          },
        }], { signal });
        const outName = uniqueEntryName(usedNames, `${stem}-watermarked.pdf`);
        zipEntries[outName] = stamped;
        results[i].outputNames.push(outName);
      } else if (config.operation === 'encrypt') {
        const encrypted = await encryptPDF(buffer, {
          userPassword: config.userPassword ?? '',
          ownerPassword: config.ownerPassword || config.userPassword || 'owner',
          permissions: { ...ALL_PDF_PERMISSIONS },
        });
        const outName = uniqueEntryName(usedNames, `${stem}-protected.pdf`);
        zipEntries[outName] = new Uint8Array(encrypted);
        results[i].outputNames.push(outName);
      } else if (config.operation === 'to-images') {
        const exported = await exportPDFPages(buffer, {
          format: config.imageFormat ?? 'png',
          range: 'all',
          dpi: config.imageDpi === 300 ? 300 : 150,
          quality: 90,
          fileName: file.name,
        }, { signal });
        const outName = uniqueEntryName(usedNames, exported.fileName);
        zipEntries[outName] = exported.data;
        results[i].outputNames.push(outName);
      } else if (config.operation === 'ocr') {
        const recognized = await recognizePDF(buffer, {
          language: config.ocrLanguage ?? 'eng',
          skipExistingText: true,
          signal,
        });
        const outName = uniqueEntryName(usedNames, `${stem}-ocr.pdf`);
        zipEntries[outName] = recognized.data;
        results[i].outputNames.push(outName);
      }
      results[i].status = 'done';
    } catch (cause) {
      if (signal?.aborted) throw cause;
      results[i].status = 'error';
      results[i].error = cause instanceof Error ? cause.message : 'Processing failed.';
    }
    onProgress?.({ completed: i + 1, total: files.length, currentFile: file.name, results: [...results] });
  }

  const zipBytes = zipSync(zipEntries, { level: 0 });
  return { zipBytes, results };
}
