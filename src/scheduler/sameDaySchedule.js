export function prepareSameDayScheduleSlot(slot) {
  return {
    time: String(slot?.time || ''),
    scheduledAt: new Date(slot?.scheduledAt),
    timezoneOffsetMinutes: Number(slot?.timezoneOffsetMinutes),
  };
}

export function isFutureSameDaySchedule({
  time,
  scheduledAt,
  timezoneOffsetMinutes,
  now = new Date(),
}) {
  const scheduled = new Date(scheduledAt);
  const current = new Date(now);
  const offset = Number(timezoneOffsetMinutes);
  if (
    !Number.isFinite(scheduled.getTime())
    || !Number.isFinite(current.getTime())
    || !Number.isInteger(offset)
    || Math.abs(offset) > 14 * 60
    || scheduled <= current
  ) {
    return false;
  }

  const localDate = (date) => new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 10);
  const localTime = new Date(scheduled.getTime() - offset * 60_000).toISOString().slice(11, 16);
  return localDate(scheduled) === localDate(current) && localTime === time;
}
