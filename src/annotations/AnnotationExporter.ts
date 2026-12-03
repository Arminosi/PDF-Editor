import type { Annotation } from './types';

export type AnnotationExportFormat = 'markdown' | 'txt' | 'json';

const TYPE_LABELS: Record<Annotation['type'], string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'Strikeout',
  freetext: 'Text Box',
  ink: 'Freehand',
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
  'sticky-note': 'Sticky Note',
  stamp: 'Stamp',
  image: 'Image',
};

export function annotationSummaryText(annotation: Annotation): string {
  switch (annotation.type) {
    case 'highlight':
    case 'underline':
    case 'strikeout':
      return annotation.selectedText?.trim() || '';
    case 'sticky-note':
      return annotation.content.trim();
    case 'freetext':
      return annotation.content.trim();
    case 'stamp':
      return annotation.stampName;
    case 'image':
      return annotation.originalFilename || 'Image';
    default:
      return '';
  }
}

export function groupAnnotationsByPage(annotations: readonly Annotation[]): Array<{ pageNumber: number; items: Annotation[] }> {
  const byPage = new Map<number, Annotation[]>();
  for (const annotation of annotations) {
    const list = byPage.get(annotation.pageNumber) ?? [];
    list.push(annotation);
    byPage.set(annotation.pageNumber, list);
  }
  return [...byPage.entries()]
    .sort(([a], [b]) => a - b)
    .map(([pageNumber, items]) => ({ pageNumber, items }));
}

export function exportAnnotationsToMarkdown(annotations: readonly Annotation[], fileName = 'document.pdf'): string {
  const groups = groupAnnotationsByPage(annotations);
  const lines: string[] = [
    `# Annotations — ${fileName}`,
    '',
    `Total annotations: ${annotations.length}`,
    '',
  ];
  for (const group of groups) {
    lines.push(`## Page ${group.pageNumber}`, '');
    for (const item of group.items) {
      const label = TYPE_LABELS[item.type] ?? item.type;
      const author = item.author ? ` (${item.author})` : '';
      const summary = annotationSummaryText(item);
      if (item.type === 'highlight' || item.type === 'underline' || item.type === 'strikeout') {
        lines.push(`- **${label}**${author}: ${summary ? `> ${summary}` : '(no extracted text)'}`);
      } else if (item.type === 'sticky-note') {
        lines.push(`- **${label}**${author}: ${summary || '(empty note)'}`);
        if (item.replies?.length) {
          for (const reply of item.replies) {
            const replyAuthor = reply.author ? `**${reply.author}**: ` : '';
            lines.push(`  - ${replyAuthor}${reply.content.trim()}`);
          }
        }
      } else {
        lines.push(`- **${label}**${author}${summary ? `: ${summary}` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function exportAnnotationsToText(annotations: readonly Annotation[], fileName = 'document.pdf'): string {
  const groups = groupAnnotationsByPage(annotations);
  const lines: string[] = [
    `Annotations - ${fileName}`,
    `Total: ${annotations.length}`,
    '',
  ];
  for (const group of groups) {
    lines.push(`=== Page ${group.pageNumber} ===`);
    for (const item of group.items) {
      const label = TYPE_LABELS[item.type] ?? item.type;
      const author = item.author ? ` [${item.author}]` : '';
      const summary = annotationSummaryText(item);
      lines.push(`[${label}]${author}${summary ? ` ${summary}` : ''}`);
      if (item.type === 'sticky-note' && item.replies?.length) {
        for (const reply of item.replies) {
          const replyAuthor = reply.author ? `${reply.author}: ` : '';
          lines.push(`  -> ${replyAuthor}${reply.content.trim()}`);
        }
      }
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function exportAnnotationsToJSON(annotations: readonly Annotation[], fileName = 'document.pdf'): string {
  return JSON.stringify({
    fileName,
    exportedAt: new Date().toISOString(),
    count: annotations.length,
    annotations: annotations.map(item => ({
      id: item.id,
      type: item.type,
      pageNumber: item.pageNumber,
      color: item.color,
      opacity: item.opacity,
      author: item.author ?? null,
      text: annotationSummaryText(item),
      replies: item.type === 'sticky-note' ? (item.replies ?? []).map(r => ({
        id: r.id,
        author: r.author ?? null,
        content: r.content,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
      })) : undefined,
      createdAt: item.createdAt instanceof Date ? item.createdAt.toISOString() : String(item.createdAt),
      modifiedAt: item.modifiedAt instanceof Date ? item.modifiedAt.toISOString() : String(item.modifiedAt),
    })),
  }, null, 2);
}

export function formatAnnotationsExport(
  annotations: readonly Annotation[],
  format: AnnotationExportFormat,
  fileName = 'document.pdf',
): { content: string; extension: string; mimeType: string } {
  switch (format) {
    case 'markdown':
      return { content: exportAnnotationsToMarkdown(annotations, fileName), extension: 'md', mimeType: 'text/markdown;charset=utf-8' };
    case 'txt':
      return { content: exportAnnotationsToText(annotations, fileName), extension: 'txt', mimeType: 'text/plain;charset=utf-8' };
    case 'json':
      return { content: exportAnnotationsToJSON(annotations, fileName), extension: 'json', mimeType: 'application/json;charset=utf-8' };
  }
}

export function downloadTextFile(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
