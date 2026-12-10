const SEVERITY_BADGES = {
  INFO: 'ℹ️ INFO',
  WARNING: '⚠️ WARNING',
  CRITICAL: '🚨 CRITICAL',
  EMERGENCY: '🔥 EMERGENCY',
};

export const DIVIDER = '────────────────────';
export const MAX_MESSAGE_CHARS = 3500;

/**
 * Escapes HTML special characters for Telegram HTML parse_mode.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function bold(value) {
  return `<b>${escapeHtml(value)}</b>`;
}

export function code(value) {
  return `<code>${escapeHtml(value)}</code>`;
}

export function pre(value) {
  return `<pre>${escapeHtml(value)}</pre>`;
}

export function italic(value) {
  return `<i>${escapeHtml(value)}</i>`;
}

export function severityBadge(severity) {
  return SEVERITY_BADGES[severity] ?? `ℹ️ ${escapeHtml(severity)}`;
}

export function panelHeader(emoji, title) {
  return `${emoji} <b>${escapeHtml(title)}</b>\n${DIVIDER}`;
}

/**
 * Renders a compact ASCII progress bar.
 * @param {number} percent
 * @param {number} [width=10]
 * @returns {string}
 */
export function progressBar(percent, width = 10) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return `[${'█'.repeat(filled)}${'░'.repeat(width - filled)}] ${clamped}%`;
}

/**
 * Truncates a list of formatted lines and appends "+N more" if needed.
 * @param {string[]} lines
 * @param {number} maxItems
 * @returns {string[]}
 */
export function truncateList(lines, maxItems = 10) {
  if (lines.length <= maxItems) return lines;
  const remaining = lines.length - maxItems;
  return [...lines.slice(0, maxItems), italic(`+${remaining} more`)];
}

/**
 * Formats a Date or ISO string in Indian Standard Time (Asia/Kolkata, 12-hour).
 * Example: "04 Dec 2026, 6:03 PM IST"
 * @param {Date | string | number | null | undefined} dateInput
 * @param {{ seconds?: boolean }} [options]
 * @returns {string}
 */
export function formatIST(dateInput, { seconds = false } = {}) {
  if (!dateInput) return 'Never';
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return 'N/A';

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).formatToParts(date);

  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  const dayPeriod = get('dayPeriod').toUpperCase();
  const timePart = seconds
    ? `${get('hour')}:${get('minute')}:${get('second')} ${dayPeriod}`
    : `${get('hour')}:${get('minute')} ${dayPeriod}`;

  return `${get('day')} ${get('month')} ${get('year')}, ${timePart} IST`;
}

/**
 * Clamps a message safely under Telegram's 3500-char target without breaking tags.
 * @param {string} htmlText
 * @param {number} [maxLen=3500]
 * @returns {string}
 */
export function clampMessage(htmlText, maxLen = MAX_MESSAGE_CHARS) {
  if (htmlText.length <= maxLen) return htmlText;
  const cut = htmlText.slice(0, maxLen - 20);
  const lastNewline = cut.lastIndexOf('\n');
  const safe = lastNewline > maxLen * 0.5 ? cut.slice(0, lastNewline) : cut;
  return `${safe}\n<i>…truncated</i>`;
}
