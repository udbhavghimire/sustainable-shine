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
  const end = rangeEnd || addDays(today, 84); // ~12 weeks ahead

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
