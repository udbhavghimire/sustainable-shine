/**
 * Expand weekly / fortnightly / monthly bookings into occurrence rows
 * so the admin leads table can show them when their service date arrives.
 */

const RECURRING = new Set(["weekly", "fortnightly", "monthly"]);
const INTERVAL_DAYS = { weekly: 7, fortnightly: 14 };

/** Parse YYYY-MM-DD (or ISO datetime) as a local calendar date. */
export function parseDateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const str = String(value).slice(0, 10);
  const [y, m, d] = str.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

export function formatDateOnly(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function addMonths(date, months, dayAnchor = null) {
  const anchor = dayAnchor ?? date.getDate();
  const y = date.getFullYear();
  const m = date.getMonth() + months;
  const target = new Date(y, m, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(anchor, lastDay));
  return target;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function isRecurringFrequency(frequency) {
  return RECURRING.has(frequency);
}

/**
 * Yield occurrence Dates within [rangeStart, rangeEnd] (inclusive).
 */
export function* iterOccurrenceDates(startDate, frequency, rangeStart, rangeEnd) {
  if (!startDate || rangeStart > rangeEnd) return;

  if (!isRecurringFrequency(frequency)) {
    if (startDate >= rangeStart && startDate <= rangeEnd) {
      yield startDate;
    }
    return;
  }

  if (frequency === "weekly" || frequency === "fortnightly") {
    const step = INTERVAL_DAYS[frequency];
    let current = new Date(startDate);
    if (current < rangeStart) {
      const diffDays = Math.floor((rangeStart - current) / 86400000);
      const skipped = Math.floor(diffDays / step) * step;
      current = addDays(current, skipped);
      if (current < rangeStart) current = addDays(current, step);
    }
    while (current <= rangeEnd) {
      yield new Date(current);
      current = addDays(current, step);
    }
    return;
  }

  // monthly — keep the original day-of-month when possible
  const anchorDay = startDate.getDate();
  let current = new Date(startDate);
  while (current < rangeStart) {
    current = addMonths(current, 1, anchorDay);
  }
  while (current <= rangeEnd) {
    if (current >= rangeStart) yield new Date(current);
    current = addMonths(current, 1, anchorDay);
  }
}

/**
 * Expand bookings into display rows for the admin leads table.
 *
 * - Cancelled bookings: original row only (no future recurrence)
 * - Recurring active: original date (if in lookback) + occurrences through horizon
 * - One-off: single row at selected_date
 *
 * Virtual rows keep parent id for API actions, plus occurrence metadata.
 */
export function expandBookingsForDisplay(
  bookings,
  {
    rangeStart,
    rangeEnd,
    today = startOfDay(new Date()),
  } = {},
) {
  const start = rangeStart || today;
  // Only project ~4 weeks ahead in "All" so far-future Dec rows don't dominate the list.
  // Today / Tomorrow / This Week filters still show the visits that fall in those windows.
  const end = rangeEnd || addDays(today, 28);

  const rows = [];

  for (const booking of bookings) {
    const original = parseDateOnly(booking.selected_date);
    if (!original) {
      rows.push({
        ...booking,
        occurrence_date: booking.selected_date,
        is_occurrence: false,
        occurrence_key: `${booking.id}`,
      });
      continue;
    }

    const frequency = booking.frequency || "once";
    const cancelled = booking.status === "cancelled";

    if (!isRecurringFrequency(frequency) || cancelled) {
      rows.push({
        ...booking,
        selected_date: formatDateOnly(original),
        occurrence_date: formatDateOnly(original),
        is_occurrence: false,
        occurrence_key: `${booking.id}`,
      });
      continue;
    }

    // Always keep the original booking visible (history), even if before `start`
    const originalStr = formatDateOnly(original);
    const seen = new Set();

    if (original < start) {
      rows.push({
        ...booking,
        selected_date: originalStr,
        occurrence_date: originalStr,
        original_selected_date: originalStr,
        is_occurrence: false,
        is_recurring: true,
        occurrence_key: `${booking.id}__${originalStr}`,
      });
      seen.add(originalStr);
    }

    for (const occ of iterOccurrenceDates(original, frequency, start, end)) {
      const occStr = formatDateOnly(occ);
      if (seen.has(occStr)) continue;
      seen.add(occStr);
      const isOriginal = occStr === originalStr;
      rows.push({
        ...booking,
        selected_date: occStr,
        occurrence_date: occStr,
        original_selected_date: originalStr,
        is_occurrence: !isOriginal,
        is_recurring: true,
        occurrence_key: `${booking.id}__${occStr}`,
      });
    }
  }

  return rows;
}

export const FREQUENCY_LABELS = {
  once: "Once",
  weekly: "Weekly",
  fortnightly: "Fortnightly",
  monthly: "Monthly",
};

/** Format a date-only value as e.g. "Fri, 18 Dec 2026" (Australian style). */
export function formatDisplayDate(value) {
  const date = parseDateOnly(value);
  if (!date) return "Not set";
  return date.toLocaleDateString("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/**
 * List occurrence dates around a visit for UI context
 * (e.g. previous 2 + this + next 4 weekly dates).
 */
export function getNearbyOccurrenceDates(
  originalDate,
  frequency,
  focusDate,
  { before = 2, after = 4 } = {},
) {
  const original = parseDateOnly(originalDate);
  const focus = parseDateOnly(focusDate) || original;
  if (!original || !focus || !isRecurringFrequency(frequency)) return [];

  const rangeStart = addDays(focus, -before * 40);
  const rangeEnd = addDays(focus, after * 40);
  const all = [...iterOccurrenceDates(original, frequency, rangeStart, rangeEnd)];
  const focusIdx = all.findIndex((d) => formatDateOnly(d) === formatDateOnly(focus));
  if (focusIdx < 0) return all.slice(0, before + after + 1).map(formatDateOnly);

  const from = Math.max(0, focusIdx - before);
  const to = Math.min(all.length, focusIdx + after + 1);
  return all.slice(from, to).map(formatDateOnly);
}
