const sectionLabel = /^(?:symptoms?|fault symptoms?|problem description|possible causes?|troubleshooting steps?|故障现象|故障表现|问题描述|现象|症状|可能原因|故障原因|排查步骤|排障步骤)$/i;
const bullet = /^(?:[-*+•●▪]\s+|[（(]?\d{1,2}(?:[.)、．）])\s*)/u;

// A release description can contain several sections. Catalogs show its first
// paragraph or list item while the reader keeps the full release description.
export function firstGuideParagraph(description) {
  if (typeof description !== 'string') return '';
  const lines = description.trim().split(/\r\n?|\n/);
  const paragraph = [];
  for (const line of lines) {
    const cleaned = line.trim();
    const heading = cleaned.replace(/^#{1,6}\s+/u, '').replace(/\*\*/g, '').replace(/[:：]\s*$/u, '').trim();
    if (!cleaned || sectionLabel.test(heading) || /^#{1,6}\s/u.test(cleaned)) {
      if (paragraph.length) break;
      continue;
    }
    if (bullet.test(cleaned)) return paragraph.length ? paragraph.join(' ') : cleaned.replace(bullet, '').trim();
    const labeled = cleaned.match(/^([^:：]{1,40})[:：]\s*(.+)$/u);
    if (labeled && sectionLabel.test(labeled[1].trim())) {
      if (paragraph.length) break;
      return labeled[2].replace(bullet, '').trim();
    }
    paragraph.push(cleaned);
  }
  return paragraph.join(' ');
}
